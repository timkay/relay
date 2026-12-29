package com.thingcontrol.relayremote;

import android.net.ssl.SSLSockets;
import org.nicotine.runtime.Bridge;
import java.io.InputStream;
import java.security.SecureRandom;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.function.Consumer;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLSocket;

/** Worker-thread ADB client; every connection stays on the phone's loopback. */
public final class LocalAdb implements Closeable {
    private static final int PEER_INFO_SIZE = 8192;
    private static final int ADB_DEVICE_GUID = 1;
    private final AdbIdentity identity;
    private volatile Socket connection;
    private volatile boolean closed;

    public LocalAdb(AdbIdentity identity) { this.identity = identity; }

    private Socket connect(int port) throws IOException {
        if (port < 1 || port > 65535) throw new IllegalArgumentException("Invalid local ADB port");
        Socket socket = new Socket();
        connection = socket;
        if (closed) { socket.close(); throw new IOException("Local ADB connection was cancelled"); }
        try {
            socket.connect(new InetSocketAddress("127.0.0.1", port), 5000);
            socket.setSoTimeout(15000); socket.setTcpNoDelay(true);
            return socket;
        } catch (IOException error) { socket.close(); throw error; }
    }

    public void pair(int port, String code, Consumer<String> progress, InputStream modules) throws Exception {
        if (!code.matches("[0-9]{6}")) throw new IllegalArgumentException("Enter the six-digit pairing code");
        try (Socket raw = connect(port);
             SSLSocket socket = (SSLSocket) identity.tls.getSocketFactory().createSocket(raw, "127.0.0.1", port, true)) {
            socket.startHandshake();
            progress.accept("Secure pairing connection established. Exchanging pairing proofs…");
            byte[] material = SSLSockets.exportKeyingMaterial(socket, "adb-label\0", null, 64);
            if (material == null) throw new IOException("Android did not export the pairing TLS key");
            byte[] password = new byte[6 + material.length];
            System.arraycopy(code.getBytes(StandardCharsets.UTF_8), 0, password, 0, 6);
            System.arraycopy(material, 0, password, 6, material.length);
            Arrays.fill(material, (byte) 0);
            byte[] seed = new byte[64];
            byte[] secret = null;
            try {
                DataInputStream input = new DataInputStream(socket.getInputStream());
                DataOutputStream output = new DataOutputStream(socket.getOutputStream());
                ByteArrayOutputStream source = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int count;
                while ((count = modules.read(buffer)) != -1) source.write(buffer, 0, count);
                new SecureRandom().nextBytes(seed);
                secret = (byte[]) Bridge.callWorker(source.toByteArray(), "apps/relay-remote/adb/pair.js",
                    password, seed, input, output);
                Arrays.fill(password, (byte) 0);
                Arrays.fill(seed, (byte) 0);
                progress.accept("Pairing proofs exchanged. Registering this app's key…");
                byte[] extracted = hmac(new byte[32], secret);
                byte[] expanded = hmac(extracted, "adb pairing_auth aes-128-gcm key\1".getBytes(StandardCharsets.UTF_8));
                SecretKeySpec key = new SecretKeySpec(Arrays.copyOf(expanded, 16), "AES");
                Arrays.fill(secret, (byte) 0); Arrays.fill(extracted, (byte) 0); Arrays.fill(expanded, (byte) 0);
                byte[] peer = new byte[PEER_INFO_SIZE];
                System.arraycopy(identity.publicKey, 0, peer, 1, identity.publicKey.length);
                Cipher encrypt = Cipher.getInstance("AES/GCM/NoPadding");
                encrypt.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, new byte[12]));
                sendPair(output, 1, encrypt.doFinal(peer));
                Cipher decrypt = Cipher.getInstance("AES/GCM/NoPadding");
                decrypt.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, new byte[12]));
                checkDeviceReply(decrypt.doFinal(receivePair(input, 1)));
            } finally {
                Arrays.fill(password, (byte) 0);
                Arrays.fill(seed, (byte) 0);
                if (secret != null) Arrays.fill(secret, (byte) 0);
            }
        } finally { connection = null; }
    }

    // Android sends a NUL-terminated device GUID, never the client RSA record.
    static void checkDeviceReply(byte[] reply) throws IOException {
        try {
            if (reply.length != PEER_INFO_SIZE || reply[0] != ADB_DEVICE_GUID || reply[1] == 0)
                throw new IOException("Invalid ADB pairing device identity");
            for (int i = 2; i < reply.length; i++) if (reply[i] == 0) return;
            throw new IOException("Unterminated ADB pairing device identity");
        } finally {
            Arrays.fill(reply, (byte) 0);
        }
    }

    private static byte[] hmac(byte[] key, byte[] bytes) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(bytes);
    }
    private static void sendPair(DataOutputStream output, int type, byte[] bytes) throws IOException {
        output.writeByte(1); output.writeByte(type); output.writeInt(bytes.length);
        output.write(bytes); output.flush();
    }
    private static byte[] receivePair(DataInputStream input, int type) throws IOException {
        if (input.readUnsignedByte() != 1 || input.readUnsignedByte() != type) throw new IOException("Invalid pairing message");
        int length = input.readInt();
        if (length < 1 || length > 16384) throw new IOException("Invalid pairing message size");
        byte[] bytes = new byte[length]; input.readFully(bytes); return bytes;
    }
    private static int command(String name) {
        return ByteBuffer.wrap(name.getBytes(StandardCharsets.US_ASCII)).order(ByteOrder.LITTLE_ENDIAN).getInt();
    }
    private static final class Packet {
        final int command, a, b;
        final byte[] body;
        Packet(int command, int a, int b, byte[] body) { this.command = command; this.a = a; this.b = b; this.body = body; }
    }
    private static int checksum(byte[] bytes) {
        int sum = 0; for (byte value : bytes) sum += value & 255; return sum;
    }
    private synchronized void send(DataOutputStream output, String name, int a, int b, byte[] body) throws IOException {
        int command = command(name);
        ByteBuffer header = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN);
        header.putInt(command).putInt(a).putInt(b).putInt(body.length).putInt(checksum(body)).putInt(~command);
        output.write(header.array()); output.write(body); output.flush();
    }
    private void send(DataOutputStream output, String name, int a, int b) throws IOException {
        send(output, name, a, b, new byte[0]);
    }
    private static Packet receive(DataInputStream input) throws IOException {
        byte[] bytes = new byte[24]; input.readFully(bytes);
        ByteBuffer header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int command = header.getInt(), a = header.getInt(), b = header.getInt();
        int length = header.getInt(), checksum = header.getInt(), magic = header.getInt();
        if (magic != ~command || length < 0 || length > 1048576) throw new IOException("Invalid local ADB packet");
        byte[] body = new byte[length]; input.readFully(body);
        if (checksum != 0 && checksum != checksum(body)) throw new IOException("ADB checksum mismatch");
        return new Packet(command, a, b, body);
    }

    public static final class PairingRejectedException extends IOException {
        PairingRejectedException() { super("Android no longer trusts Relay Remote. Pair with this phone."); }
    }
    public void helper(int port, String apk, String configuration, Consumer<String> line) throws Exception {
        if (!apk.startsWith("/data/app/") || apk.indexOf('\'') >= 0) throw new IllegalArgumentException("Invalid installed APK path");
        shell(port, "CLASSPATH='" + apk + "' app_process / com.thingcontrol.relayremote.HelperBootstrap", configuration, line);
    }
    public void detachedHelper(int port, String apk, int controlPort, String token) throws Exception {
        if (!apk.startsWith("/data/app/") || apk.indexOf('\'') >= 0 || controlPort < 1 || controlPort > 65535 ||
                !token.matches("[a-f0-9]{64}"))
            throw new IllegalArgumentException("Invalid detached helper startup");
        // Toybox setsid forks only for a process-group leader. The outer
        // session makes the inner exec its leader, forcing a grandchild that
        // survives adbd reaping the original shell when its channel closes.
        shell(port, "CLASSPATH='" + apk + "' setsid sh -c 'exec setsid app_process / com.thingcontrol.relayremote.HelperBootstrap " +
                controlPort + " " + token + "' </dev/null >/dev/null 2>&1", null,
                line -> { if (!line.trim().isEmpty()) throw new IllegalStateException(line); });
    }
    public void returnToApp(int port, String packageName) throws Exception {
        shell(port, "am start -W -f 0x34000000 -n " + packageName + "/org.nicotine.android.HostActivity", null,
                line -> { if (line.startsWith("Error:")) throw new IllegalStateException(line); });
    }
    private void shell(int port, String commandText, String configuration, Consumer<String> line) throws Exception {
        try (Socket raw = connect(port)) {
            DataInputStream input = new DataInputStream(raw.getInputStream());
            DataOutputStream output = new DataOutputStream(raw.getOutputStream());
            send(output, "CNXN", 0x01000001, 1048576, "host::\0".getBytes(StandardCharsets.UTF_8));
            if (receive(input).command != command("STLS")) throw new IOException("Pair with wireless debugging first");
            send(output, "STLS", 0x01000000, 0);
            try (SSLSocket socket = (SSLSocket) identity.tls.getSocketFactory().createSocket(raw, "127.0.0.1", port, true)) {
                socket.startHandshake();
                input = new DataInputStream(socket.getInputStream()); output = new DataOutputStream(socket.getOutputStream());
                if (receive(input).command != command("CNXN")) throw new PairingRejectedException();
                String service = "shell:" + commandText + "\0";
                send(output, "OPEN", 1, 0, service.getBytes(StandardCharsets.UTF_8));
                int remote = 0; boolean configured = false;
                ByteArrayOutputStream pending = new ByteArrayOutputStream();
                while (!socket.isClosed()) {
                    Packet packet = receive(input);
                    if (packet.command == command("OKAY")) {
                        remote = packet.a;
                        if (!configured && configuration!=null) {
                            send(output, "WRTE", 1, remote, (configuration + '\n').getBytes(StandardCharsets.UTF_8));
                            configured = true; socket.setSoTimeout(0);
                        }
                    } else if (packet.command == command("WRTE")) {
                        send(output, "OKAY", 1, packet.a);
                        for (byte value : packet.body) {
                            if (value == 10) { line.accept(pending.toString("UTF-8")); pending.reset(); }
                            else {
                                if (pending.size() >= 16384) throw new IOException("Helper response too large");
                                pending.write(value);
                            }
                        }
                    } else if (packet.command == command("CLSE")) {
                        send(output, "CLSE", 1, remote); return;
                    } else throw new IOException("Unexpected local ADB packet");
                }
            }
        } catch (javax.net.ssl.SSLException error) {
            // Android explicitly rejects a forgotten ADB certificate with this
            // TLS alert. Transport failures do not mean trust was revoked.
            if (error.getMessage()!=null && error.getMessage().contains("SSLV3_ALERT_CERTIFICATE_UNKNOWN"))
                throw new PairingRejectedException();
            throw error;
        } finally { connection = null; }
    }

    // UI lifecycle cancellation closes only the raw socket. The worker owns
    // TLS close_notify, which must never block the Activity/Service thread.
    @Override public void close() {
        closed = true;
        Socket socket = connection; connection = null;
        if (socket != null) {
            try { socket.close(); }
            catch (IOException error) { throw new UncheckedIOException(error); }
        }
    }
}
