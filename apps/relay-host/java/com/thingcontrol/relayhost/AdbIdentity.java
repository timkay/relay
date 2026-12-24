package com.thingcontrol.relayhost;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.math.BigInteger;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;
import java.util.Date;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.X509ExtendedKeyManager;
import javax.net.ssl.X509TrustManager;
import javax.security.auth.x500.X500Principal;

/** Persistent, nonexportable identity for this app's loopback ADB connection. */
public final class AdbIdentity {
    public final SSLContext tls;
    public final byte[] publicKey;

    public AdbIdentity() throws Exception {
        // Preserve existing installed pairings and their Android Keystore key.
        this("thingcontrol.relayhost.adb.tls", "CN=Nicotine Relay Remote", "relay-remote@android");
    }

    /** Other app packages can reuse pairing without impersonating Relay's name. */
    public AdbIdentity(final String alias, String subject, String keyComment) throws Exception {
        if (alias == null || alias.isEmpty() || !keyComment.matches("[A-Za-z0-9@._-]{1,100}"))
            throw new IllegalArgumentException("Invalid ADB identity name");
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(alias)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA", "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(2048)
                .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA1,
                    KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1,
                    KeyProperties.SIGNATURE_PADDING_RSA_PSS)
                // Conscrypt builds RSA-PSS padding and requests the Keystore's
                // raw private-key operation for its TLS CertificateVerify.
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE,
                    KeyProperties.ENCRYPTION_PADDING_RSA_PKCS1)
                .setCertificateSubject(new X500Principal(subject))
                .setCertificateSerialNumber(BigInteger.ONE)
                .setCertificateNotBefore(new Date(System.currentTimeMillis() - 86400000L))
                .setCertificateNotAfter(new Date(System.currentTimeMillis() + 315360000000L))
                .build());
            generator.generateKeyPair();
        }
        final PrivateKey key = (PrivateKey) store.getKey(alias, null);
        final X509Certificate certificate = (X509Certificate) store.getCertificate(alias);
        publicKey = adbPublicKey((RSAPublicKey) certificate.getPublicKey(), keyComment);
        X509ExtendedKeyManager manager = new X509ExtendedKeyManager() {
            @Override public String chooseClientAlias(String[] types, Principal[] issuers, Socket socket) {
                return types != null && Arrays.asList(types).contains("RSA") ? alias : null;
            }
            @Override public String[] getClientAliases(String type, Principal[] issuers) {
                return "RSA".equals(type) ? new String[]{alias} : null;
            }
            @Override public String chooseServerAlias(String type, Principal[] issuers, Socket socket) { return null; }
            @Override public String[] getServerAliases(String type, Principal[] issuers) { return null; }
            @Override public X509Certificate[] getCertificateChain(String name) { return new X509Certificate[]{certificate}; }
            @Override public PrivateKey getPrivateKey(String name) { return key; }
        };
        // This context is used only with 127.0.0.1. The pairing code authenticates
        // the TLS transcript using SPAKE2 and the TLS key exporter below.
        X509TrustManager localTrust = new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) {}
        };
        tls = SSLContext.getInstance("TLSv1.3");
        tls.init(new KeyManager[]{manager}, new X509TrustManager[]{localTrust}, null);
    }

    public SSLContext getTls() { return tls; }
    public byte[] getPublicKey() { return publicKey; }

    static byte[] adbPublicKey(RSAPublicKey key) {
        return adbPublicKey(key, "relay-remote@android");
    }

    static byte[] adbPublicKey(RSAPublicKey key, String keyComment) {
        BigInteger modulus = key.getModulus();
        ByteBuffer bytes = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN);
        bytes.putInt(64).putInt(modulus.modInverse(BigInteger.ONE.shiftLeft(32)).negate().intValue());
        for (int index = 0; index < 64; index++) bytes.putInt(modulus.shiftRight(index * 32).intValue());
        BigInteger rr = BigInteger.ONE.shiftLeft(4096).mod(modulus);
        for (int index = 0; index < 64; index++) bytes.putInt(rr.shiftRight(index * 32).intValue());
        bytes.putInt(key.getPublicExponent().intValue());
        return (Base64.encodeToString(bytes.array(), Base64.NO_WRAP) + " " + keyComment + "\0")
            .getBytes(StandardCharsets.UTF_8);
    }
}
