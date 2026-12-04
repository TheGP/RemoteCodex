# JSch resolves these SSH and key-file algorithms by class name.
-keep class com.jcraft.jsch.jce.** { *; }
-keep class com.jcraft.jsch.bc.** { *; }
-keep class com.jcraft.jsch.** extends com.jcraft.jsch.KeyExchange { *; }
-keep class com.jcraft.jsch.UserAuthNone { *; }
-keep class com.jcraft.jsch.UserAuthPublicKey { *; }
-keep class com.jcraft.jsch.jbcrypt.JBCrypt { *; }
-keep class com.jcraft.jsch.CipherNone { *; }
