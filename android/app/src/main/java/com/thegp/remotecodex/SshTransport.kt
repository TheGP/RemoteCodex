package com.thegp.remotecodex

import android.content.Context
import android.util.Base64
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchAlgoNegoFailException
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.KeyPair
import com.jcraft.jsch.Session
import com.jcraft.jsch.UserInfo
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties

internal const val maxRequestBytes = 1024 * 1024
internal const val maxPrivateKeyBytes = 64 * 1024
private const val maxResponseBytes = 16 * 1024 * 1024
private const val maxCompanionErrorBytes = 4096
private const val companionCommand = "exec /bin/sh -c 'export PATH=\"\$PATH:/usr/local/bin:/usr/bin:/bin\"; " +
    "if command -v remote-codex-android >/dev/null 2>&1; then exec remote-codex-android; fi; " +
    "exec node \"\$HOME/.local/share/remote-codex-android/app/android/companion/relay.cjs\" \"\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}/remote-codex-android/control.sock\"'"

internal data class ImportedKey(val privateKey: String, val passphrase: String?)
internal class UntrustedServer(val fingerprint: String, val legacyFingerprint: Boolean) : Exception("Confirm the SSH server’s identity.")

internal fun encodePastedPrivateKey(text: CharSequence): ByteArray {
    val key = text.trim().removePrefix("\uFEFF").trim()
    require(key.isNotEmpty()) { "Paste an SSH private key." }
    require(key.length < maxPrivateKeyBytes) { "The private key is too large." }
    return "$key\n".toByteArray()
}

internal data class Profile(val host: String, val user: String, val port: Int, val fingerprint: String, val importedKey: ImportedKey? = null, val legacyFingerprint: Boolean = false) {
    fun validate() {
        require(host.matches(Regex("[A-Za-z0-9_.:\\[\\]-]{1,253}")) && !host.startsWith("-")) { "Enter the server hostname or IP." }
        require(user.matches(Regex("[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}"))) { "Enter the SSH username." }
        require(port in 1..65535) { "Enter an SSH port from 1 to 65535." }
        require(fingerprint.isEmpty() || fingerprint.matches(Regex("SHA256:[A-Za-z0-9+/]{43}"))) { "Invalid server fingerprint." }
    }
}

private class CompanionErrors : OutputStream() {
    private val bytes = ByteArrayOutputStream()

    @Synchronized override fun write(value: Int) {
        if (bytes.size() < maxCompanionErrorBytes) bytes.write(value)
    }

    @Synchronized override fun write(value: ByteArray, offset: Int, length: Int) {
        bytes.write(value, offset, minOf(length, maxCompanionErrorBytes - bytes.size()))
    }

    @Synchronized fun lines(): List<String> = bytes.toString("UTF-8").replace(Regex("\\u001b\\[[0-?]*[ -/]*[@-~]"), "")
        .lineSequence().map { line -> line.filterNot { it.isISOControl() || it.category == CharCategory.FORMAT }.trim() }
        .filter { it.isNotEmpty() }.toList()
}

internal class PairingKey(context: Context) {
    private val prefs = context.getSharedPreferences("ssh-identity", Context.MODE_PRIVATE)
    private val alias = "remote-codex-ssh"
    private val crypto by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private fun encryptionKey(): SecretKey {
        val existing = crypto.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }

    fun publicKey(): String {
        prefs.getString("public", null)?.let { return it }
        val pair = KeyPair.genKeyPair(JSch(), KeyPair.RSA, 3072)
        try {
            val raw = ByteArrayOutputStream().also { pair.writePrivateKey(it) }.toByteArray()
            val public = ByteArrayOutputStream().also { pair.writePublicKey(it, "remote-codex-android") }.toString("US-ASCII").trim()
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, encryptionKey())
            val encrypted = try { cipher.doFinal(raw) } finally { raw.fill(0) }
            check(prefs.edit().putString("public", public).putString("sealed", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP)).commit()) { "Could not save the phone's SSH key." }
            return public
        } finally { pair.dispose() }
    }

    private fun seal(raw: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, encryptionKey())
        return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(raw), Base64.NO_WRAP)
    }

    private fun unseal(value: String): ByteArray {
        val (iv, sealed) = value.split(':', limit = 2)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, encryptionKey(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
        return cipher.doFinal(Base64.decode(sealed, Base64.NO_WRAP))
    }

    fun importKey(raw: ByteArray, passphrase: ByteArray): ImportedKey {
        require(raw.size <= maxPrivateKeyBytes) { "The private key is too large." }
        val key = try { KeyPair.load(JSch(), raw, null) }
        catch (_: JSchException) { throw IllegalArgumentException("Enter a valid SSH private key.") }
        try {
            val encrypted = key.isEncrypted
            require(!encrypted || passphrase.isNotEmpty() && key.decrypt(passphrase)) { "Enter the private key’s passphrase." }
            return ImportedKey(seal(raw), if (encrypted) seal(passphrase) else null)
        } finally { key.dispose() }
    }

    fun configure(client: JSch, importedKey: ImportedKey?) {
        if (importedKey != null) {
            val raw = unseal(importedKey.privateKey)
            var passphrase: ByteArray? = null
            try {
                passphrase = importedKey.passphrase?.let(::unseal)
                client.addIdentity("Remote Codex Android", raw, null, passphrase)
            } finally {
                raw.fill(0)
                passphrase?.fill(0)
            }
            return
        }
        publicKey()
        val sealed = Base64.decode(prefs.getString("sealed", null) ?: error("Missing phone SSH key."), Base64.NO_WRAP)
        val iv = Base64.decode(prefs.getString("iv", null) ?: error("Missing phone SSH key metadata."), Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, encryptionKey(), GCMParameterSpec(128, iv))
        val raw = cipher.doFinal(sealed)
        try { client.addIdentity("Remote Codex Android", raw, null, null) }
        finally { raw.fill(0) }
    }
}

internal class SshTransport(private val profile: Profile, configureIdentity: (JSch) -> Unit) {
    private val client = JSch()
    private var session: Session
    var legacyFingerprint = profile.legacyFingerprint
        private set
    private var channel: ChannelExec? = null
    private var output: OutputStream? = null
    private var observedFingerprint: String? = null

    init {
        profile.validate()
        client.hostKeyRepository = object : HostKeyRepository {
            override fun check(host: String, key: ByteArray): Int {
                val hash = MessageDigest.getInstance("SHA-256").digest(key)
                val actual = "SHA256:" + Base64.encodeToString(hash, Base64.NO_WRAP or Base64.NO_PADDING)
                observedFingerprint = actual
                return if (MessageDigest.isEqual(actual.toByteArray(), profile.fingerprint.toByteArray())) HostKeyRepository.OK else HostKeyRepository.CHANGED
            }
            override fun add(hostkey: HostKey?, ui: UserInfo?) = Unit
            override fun remove(host: String?, type: String?) = Unit
            override fun remove(host: String?, type: String?, key: ByteArray?) = Unit
            override fun getKnownHostsRepositoryID(): String = "Pinned Remote Codex server"
            override fun getHostKey(): Array<HostKey> = emptyArray()
            override fun getHostKey(host: String?, type: String?): Array<HostKey> = emptyArray()
        }
        session = createSession()
        configureIdentity(client)
    }

    private fun createSession(): Session = client.getSession(profile.user, profile.host.removeSurrounding("[", "]"), profile.port).apply {
        setConfig("StrictHostKeyChecking", "yes")
        setConfig("PreferredAuthentications", "publickey")
        if (legacyFingerprint) {
            // Prefer the host key types the previous Android version could pin.
            setConfig("server_host_key", JSch.getConfig("server_host_key").split(',').filterNot { it.startsWith("ssh-ed25519") }.joinToString(","))
        }
        serverAliveInterval = 15000
        serverAliveCountMax = 2
    }

    fun authenticate() {
        try {
            try { session.connect(12000) }
            catch (failure: JSchAlgoNegoFailException) {
                if (!legacyFingerprint || failure.algorithmName != "server_host_key") throw failure
                legacyFingerprint = false
                session = createSession()
                session.connect(12000)
            }
        } catch (failure: JSchException) {
            val actual = observedFingerprint
            if (actual != null && actual != profile.fingerprint) throw UntrustedServer(actual, legacyFingerprint)
            throw failure
        }
    }

    fun open(onLine: (String) -> Unit, onClosed: (String) -> Unit) {
        authenticate()
        val exec = session.openChannel("exec") as ChannelExec
        channel = exec
        val errors = CompanionErrors()
        exec.setPty(false)
        exec.setCommand(if (profile.importedKey != null) companionCommand else "remote-codex-android")
        exec.setErrStream(errors)
        val input = BufferedInputStream(exec.inputStream)
        output = exec.outputStream
        try { exec.connect(12000) }
        catch (failure: JSchException) {
            throw IOException("SSH connected, but the Android companion command could not start. ${failure.message.orEmpty()}".trim(), failure)
        }
        Thread({
            var receivedLine = false
            val failure = try {
                val line = ByteArrayOutputStream()
                while (true) {
                    val byte = input.read()
                    if (byte == -1) break
                    if (byte == 10) {
                        receivedLine = true
                        onLine(line.toString("UTF-8"))
                        line.reset()
                    } else {
                        check(line.size() < maxResponseBytes) { "Mobile server response exceeds its limit." }
                        line.write(byte)
                    }
                }
                null
            } catch (failure: Exception) { failure }
            val details = errors.lines()
            val message = when {
                details.any { "Android companion is unavailable" in it } ->
                    "SSH connected, but the Android companion socket is unavailable. Run systemctl --user status remote-codex-android on the server."
                details.any { "Cannot find module" in it && "/android/companion/relay.cjs" in it } ->
                    "SSH connected, but the Android companion relay is missing. Install the Remote Codex Android companion for this SSH account."
                else -> {
                    val summary = if (receivedLine) "The Android companion connection closed."
                        else "SSH connected, but the Android companion closed before responding."
                    val explanation = details.take(4).joinToString("\n").take(800).ifBlank { failure?.message.orEmpty() }
                        .ifBlank { if (exec.exitStatus > 0) "Remote command exited with code ${exec.exitStatus}." else "" }
                        .ifBlank { if (receivedLine) "" else "Run systemctl --user status remote-codex-android on the server." }
                    if (explanation.isEmpty()) summary else "$summary\n$explanation"
                }
            }
            try { onClosed(message) } finally { input.close() }
        }, "remote-codex-ssh-reader").apply { isDaemon = true }.start()
    }

    fun send(line: String) {
        require(!line.contains('\n') && line.toByteArray().size <= maxRequestBytes) { "The mobile request is too large." }
        val stream = output ?: error("The SSH connection is closed.")
        stream.write((line + "\n").toByteArray())
        stream.flush()
    }

    fun close() {
        channel?.disconnect()
        session.disconnect()
        client.removeAllIdentity()
    }
}
