package com.thingcontrol.relay;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.InetAddress;
import java.net.Inet4Address;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Android asynchronous discovery/DNS. Callbacks queue data; only the UI thread
 * enters Nicotine. No remote code or credentials pass through this adapter. */
public final class HostDiscovery {
    private final NsdManager manager;
    private final ArrayList<NsdManager.DiscoveryListener> listeners = new ArrayList<>();
    private final ArrayDeque<JSONObject> events = new ArrayDeque<>();
    private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
    private final ExecutorService resolver = Executors.newSingleThreadExecutor();
    private final ExecutorService probes = Executors.newFixedThreadPool(2);
    private boolean resolving;
    private volatile boolean closed;
    public HostDiscovery(Context context) { manager=context.getSystemService(NsdManager.class); }
    private synchronized void emit(JSONObject event) {
        if (!closed) { if (events.size()>=512) events.removeFirst(); events.addLast(event); }
    }
    public synchronized String drain() {
        JSONArray result=new JSONArray();
        while (!events.isEmpty()) result.put(events.removeFirst());
        return result.toString();
    }
    public static boolean isLocalAddress(String host) throws java.net.SocketException, java.net.UnknownHostException {
        if (!host.matches("[0-9.]+")) return false;
        InetAddress address=InetAddress.getByName(host);
        return address.isLoopbackAddress() || java.net.NetworkInterface.getByInetAddress(address)!=null;
    }
    public void start() {
        if (!listeners.isEmpty() || closed) return;
        for (String type : new String[]{"_rfb._tcp.","_rdp._tcp."}) {
            NsdManager.DiscoveryListener listener=new NsdManager.DiscoveryListener() {
                public void onDiscoveryStarted(String type) {}
                public void onDiscoveryStopped(String type) {}
                public void onStartDiscoveryFailed(String type,int error) { error("Discovery could not start ("+error+")"); }
                public void onStopDiscoveryFailed(String type,int error) { error("Discovery could not stop ("+error+")"); }
                public void onServiceFound(NsdServiceInfo info) { enqueue(info); }
                public void onServiceLost(NsdServiceInfo info) {
                    try { emit(new JSONObject().put("lost",info.getServiceName()+"|"+info.getServiceType())); }
                    catch (Exception error) { error(error.getMessage()); }
                }
            };
            listeners.add(listener);
            manager.discoverServices(type,NsdManager.PROTOCOL_DNS_SD,listener);
        }
    }
    private synchronized void enqueue(NsdServiceInfo info) {
        if (closed || pending.size()>=256) return;
        pending.addLast(info); next();
    }
    private synchronized void next() {
        if (closed || resolving || pending.isEmpty()) return;
        resolving=true;
        manager.resolveService(pending.removeFirst(),new NsdManager.ResolveListener() {
            public void onResolveFailed(NsdServiceInfo info,int error) { finished(); }
            public void onServiceResolved(NsdServiceInfo info) {
                try {
                    InetAddress address=info.getHost();
                    if (address instanceof Inet4Address) {
                        String protocol=info.getServiceType().contains("_rdp") ? "rdp" : "vnc";
                        byte[] connection=info.getAttributes().get("connection");
                        byte[] profile=info.getAttributes().get("profile");
                        if (connection!=null && "apple".equals(new String(connection,java.nio.charset.StandardCharsets.UTF_8)) ||
                            profile!=null && "relay-android".equals(new String(profile,java.nio.charset.StandardCharsets.UTF_8))) protocol="apple";
                        JSONObject event=new JSONObject().put("discovered",true).put("service",info.getServiceName()+"|"+info.getServiceType())
                            .put("name",info.getServiceName()).put("host",address.getHostAddress()).put("address",address.getHostAddress())
                            .put("port",info.getPort()).put("backend",protocol);
                        emit(event);
                        if ("vnc".equals(protocol) && !closed) probeBackend(event,address,info.getPort());
                    }
                } catch (Exception error) { error(error.getMessage()); }
                finally { finished(); }
            }
        });
    }
    private synchronized void finished() { resolving=false; next(); }
    private void probeBackend(JSONObject event,InetAddress address,int port) {
        // Read only the greeting, without credentials or starting a session.
        // Keep socket waits off Android's discovery callbacks and UI thread.
        probes.execute(() -> {
            if (closed) return;
            try (java.net.Socket socket=new java.net.Socket()) {
                socket.connect(new java.net.InetSocketAddress(address,port),1000);
                long deadline=android.os.SystemClock.elapsedRealtime()+1000;
                byte[] banner=new byte[12]; int offset=0;
                while (offset<banner.length) {
                    long remaining=deadline-android.os.SystemClock.elapsedRealtime();
                    if (remaining<=0 || closed) return;
                    socket.setSoTimeout((int)remaining);
                    int count=socket.getInputStream().read(banner,offset,banner.length-offset);
                    if (count<0) return;
                    offset+=count;
                }
                if ("RFB 003.889\n".equals(new String(banner,java.nio.charset.StandardCharsets.US_ASCII)))
                    emit(new JSONObject(event.toString()).put("backend","apple"));
            } catch (Exception ignored) { /* Keep the discovered VNC service when probing is unavailable. */ }
        });
    }
    public void resolve(String id,String hostname) {
        resolver.execute(() -> {
            try {
                for (InetAddress address:InetAddress.getAllByName(hostname)) if (address instanceof Inet4Address) {
                    emit(new JSONObject().put("resolved",id).put("address",address.getHostAddress())); return;
                }
                emit(new JSONObject().put("resolved",id).put("error","No IPv4 address found"));
            } catch (Exception error) {
                try { emit(new JSONObject().put("resolved",id).put("error","Cannot resolve "+hostname)); }
                catch (Exception ignored) {}
            }
        });
    }
    private void error(String text) {
        try { emit(new JSONObject().put("error",text)); } catch (Exception ignored) {}
    }
    public synchronized void close() {
        if (closed) return;
        closed=true;
        for (NsdManager.DiscoveryListener listener:listeners) {
            try { manager.stopServiceDiscovery(listener); } catch (IllegalArgumentException ignored) {}
        }
        listeners.clear(); pending.clear(); events.clear(); resolver.shutdownNow(); probes.shutdownNow();
    }
}
