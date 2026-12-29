package com.thingcontrol.relayremote;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Process;
import java.io.EOFException;
import java.io.File;
import java.io.IOException;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkRequest;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.InetAddress;
import java.net.ConnectException;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** Android foreground lifetime, notification replies and phone-local ADB startup.
 * The UI, desktop wire protocol, capture and input are JavaScript components. */
public final class HostService extends Service {
    static { System.loadLibrary("nicotine"); }
    private final ExecutorService workers = Executors.newCachedThreadPool();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<NsdManager.DiscoveryListener> listeners = new ArrayList<>();
    private final Map<String,NsdManager.ServiceInfoCallback> serviceWatchers = new LinkedHashMap<>();
    private final ArrayDeque<Resolve> resolveQueue = new ArrayDeque<>();
    private final HostState state = HostState.INSTANCE;
    private AdbIdentity identity;
    private volatile LocalAdb pairing;
    private volatile HelperConnection helper;
    private final ConnectivityManager.NetworkCallback addressChanges=new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { refreshAddresses(); }
        @Override public void onLost(Network network) { refreshAddresses(); }
        @Override public void onLinkPropertiesChanged(Network network,LinkProperties properties) { refreshAddresses(); }
    };
    private void refreshAddresses() {
        if (closed) return;
        workers.execute(() -> {
            HelperConnection current=helper;
            if (current==null || closed) return;
            try { current.sendDeviceInfo(DeviceIdentity.snapshot(this).toString()); }
            catch (Exception error) { status("Could not refresh sharing addresses: "+error.getMessage()); }
        });
    }
    private volatile DesktopAdvertisement advertisement;
    private volatile boolean userOperation;
    private volatile boolean closed;
    private NsdManager discovery;
    private String pairingService = "";
    private String connectionService = "";
    private boolean resolving;
    private boolean sharingWanted;
    private final Runnable retrySharing = () -> {
        if (!closed && sharingWanted) requestSharing();
    };
    private volatile boolean returnAfterPairing;
    private ScreenshotFolderWatcher screenshotFolderWatcher;
    private volatile boolean recognizingScreenshot;

    private static final class Resolve {
        final NsdServiceInfo info;
        final boolean pair;
        final String key;
        Resolve(NsdServiceInfo info, boolean pair, String key) { this.info=info; this.pair=pair; this.key=key; }
    }
    @Override public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel("relay-remote", "Relay Remote", NotificationManager.IMPORTANCE_DEFAULT));
        startForeground(1, notification(false));
        getSystemService(ConnectivityManager.class).registerNetworkCallback(
            new NetworkRequest.Builder().clearCapabilities().build(),addressChanges);
        discovery = getSystemService(NsdManager.class);
        discover("_adb-tls-pairing._tcp.", true);
        discover("_adb-tls-connect._tcp.", false);
    }
    private Notification notification(boolean pair) {
        Intent activity = new Intent().setClassName(this, "org.nicotine.android.HostActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 1, activity,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = new Notification.Builder(this, "relay-remote")
                .setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle("Relay Remote")
                .setContentText(state.getStatus()).setStyle(new Notification.BigTextStyle().bigText(state.getStatus()))
                .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true);
        if (pair) {
            PendingIntent reply = PendingIntent.getBroadcast(this, 2, new Intent(this, PairingReceiver.class),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(null, "Enter pairing code", reply)
                    .addRemoteInput(new RemoteInput.Builder("pair-code").setLabel("Six-digit code").build()).build());
        }
        PendingIntent stop = PendingIntent.getService(this, 3, new Intent(this, HostService.class).setAction("quit"),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        builder.addAction(new Notification.Action.Builder(null, "Stop", stop).build());
        return builder.build();
    }
    private void status(String text) {
        state.update(text);
        getSharedPreferences("diagnostics", MODE_PRIVATE).edit().putString("lastStatus",text).apply();
        if (!closed) getSystemService(NotificationManager.class).notify(1,notification(state.getPairingPort()>0));
    }
    private boolean ownAddress(NsdServiceInfo info) {
        List<InetAddress> addresses = Build.VERSION.SDK_INT>=34 ? info.getHostAddresses() :
                info.getHost()==null ? Collections.emptyList() : Collections.singletonList(info.getHost());
        Set<InetAddress> own = new HashSet<>();
        try {
            for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces()))
                own.addAll(Collections.list(network.getInetAddresses()));
        } catch (SocketException error) { throw new IllegalStateException("Cannot read local network interfaces",error); }
        for (InetAddress address : addresses) if (address.isLoopbackAddress() || own.contains(address)) return true;
        return false;
    }
    private void found(NsdServiceInfo info, boolean pair, String key) {
        if (closed || !ownAddress(info)) return;
        if (pair) {
            pairingService=key;
            state.setPairingPort(info.getPort());
            getSharedPreferences("diagnostics",MODE_PRIVATE).edit()
                .putInt("activePairingPort",info.getPort()).apply();
            if (!userOperation) status("Local pairing service found. Enter the six-digit code in the Relay Remote notification.");
            else getSystemService(NotificationManager.class).notify(1,notification(true));
        } else {
            connectionService=key;
            state.setConnectionPort(info.getPort());
            if (sharingWanted) requestSharing();
        }
    }
    private void lost(String key) {
        if (pairingService.equals(key)) {
            pairingService="";
            state.setPairingPort(0);
            getSharedPreferences("diagnostics",MODE_PRIVATE).edit().putInt("activePairingPort",0).apply();
            if (!closed) getSystemService(NotificationManager.class).notify(1,notification(false));
        }
        if (connectionService.equals(key)) { connectionService=""; state.setConnectionPort(0); }
    }
    private void resolveNext() {
        if (closed || resolving || resolveQueue.isEmpty()) return;
        Resolve next=resolveQueue.removeFirst();
        resolving=true;
        discovery.resolveService(next.info,new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo info,int error) { resolving=false; resolveNext(); }
            @Override public void onServiceResolved(NsdServiceInfo info) {
                found(info,next.pair,next.key);
                resolving=false; resolveNext();
            }
        });
    }
    private void discover(String type, boolean pair) {
        NsdManager.DiscoveryListener listener=new NsdManager.DiscoveryListener() {
            @Override public void onDiscoveryStarted(String type) {}
            @Override public void onDiscoveryStopped(String type) {}
            @Override public void onStartDiscoveryFailed(String type,int error) {
                status("Wireless-debugging discovery failed ("+error+"). Reopen Wireless debugging.");
            }
            @Override public void onStopDiscoveryFailed(String type,int error) {}
            @Override public void onServiceLost(NsdServiceInfo info) {
                String key=type+info.getServiceName();
                lost(key);
                if (Build.VERSION.SDK_INT>=34) {
                    NsdManager.ServiceInfoCallback watcher=serviceWatchers.remove(key);
                    if (watcher!=null) discovery.unregisterServiceInfoCallback(watcher);
                }
            }
            @Override public void onServiceFound(NsdServiceInfo info) {
                String key=type+info.getServiceName();
                resolveQueue.addLast(new Resolve(info,pair,key));
                resolveNext();
                if (Build.VERSION.SDK_INT>=34 && !serviceWatchers.containsKey(key)) {
                    NsdManager.ServiceInfoCallback watcher=new NsdManager.ServiceInfoCallback() {
                        @Override public void onServiceInfoCallbackRegistrationFailed(int error) { serviceWatchers.remove(key); }
                        @Override public void onServiceInfoCallbackUnregistered() {}
                        @Override public void onServiceLost() { lost(key); }
                        @Override public void onServiceUpdated(NsdServiceInfo changed) { found(changed,pair,key); }
                    };
                    serviceWatchers.put(key,watcher);
                    discovery.registerServiceInfoCallback(info,getMainExecutor(),watcher);
                }
            }
        };
        listeners.add(listener);
        discovery.discoverServices(type,NsdManager.PROTOCOL_DNS_SD,listener);
    }
    private synchronized AdbIdentity identity() {
        if (identity==null) try { identity=new AdbIdentity(); }
        catch (Exception error) { throw new IllegalStateException("Cannot open the local ADB identity",error); }
        return identity;
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        String action=intent==null ? null : intent.getAction();
        if (action==null || action.equals("share") || action.equals("prepare") || action.equals("start")) requestSharing();
        else switch (action) {
            case "arm-folder": {
                returnAfterPairing=true;
                requestSharing();
                if (screenshotFolderWatcher!=null) screenshotFolderWatcher.close();
                String folder=getSharedPreferences("host",MODE_PRIVATE).getString("screenshotFolder",null);
                if (folder==null) { status("Choose the Screenshots folder before pairing."); break; }
                try {
                    screenshotFolderWatcher=new ScreenshotFolderWatcher(this,Uri.parse(folder));
                    if (!screenshotFolderWatcher.arm(uri->processScreenshot(uri,null),this::status))
                        status("Choose the Screenshots folder again to allow read access.");
                    else status("Enable Wireless debugging. If saved access does not work, open the pairing-code dialog and take a screenshot within two minutes.");
                } catch (IllegalArgumentException error) { status("Choose the Screenshots folder again before pairing."); }
                break;
            }
            case "screenshot": {
                screenshotReceived(intent.getStringExtra("screenshot-path"));
                break;
            }
            case "pair": {
                userOperation=true;
                String code=intent.getStringExtra("code");
                int port=intent.getIntExtra("port",state.getPairingPort());
                if (port<1 || port>65535) {
                    status("No active pairing port. Keep the pairing-code dialog open and wait for its notification.");
                    return START_NOT_STICKY;
                }
                if (pairing!=null) { status("Pairing is already in progress."); return START_NOT_STICKY; }
                workers.execute(() -> pair(port,code==null ? "" : code));
                break;
            }
            case "reconfigure": {
                sharingWanted=true;
                HelperConnection previous=helper;
                helper=null;
                if (previous!=null) previous.close();
                if (advertisement!=null) advertisement.close();
                advertisement=null;
                requestSharing();
                break;
            }
            case "stop":
                sharingWanted=false;
                if (helper!=null) helper.close();
                status("Stopped.");
                break;
            case "quit": sharingWanted=false; stopSelf(); break;
        }
        return sharingWanted ? START_STICKY : START_NOT_STICKY;
    }
    private void screenshotReceived(String path) {
        try {
            if (path==null) throw new IOException("Missing screenshot");
            File image=new File(path).getCanonicalFile();
            if (!getCacheDir().getCanonicalFile().equals(image.getParentFile()) ||
                !image.getName().startsWith("pairing-screenshot-") || !image.isFile() ||
                image.length()<1 || image.length()>8*1024*1024) throw new IOException("Invalid screenshot");
            int port=state.getPairingPort();
            boolean active=port>0 && !pairingService.isEmpty();
            getSharedPreferences("diagnostics",MODE_PRIVATE).edit()
                .putLong("screenshotReceivedAt",System.currentTimeMillis())
                .putBoolean("screenshotPairingActive",active)
                .putInt("screenshotPairingPort",port)
                .apply();
            processScreenshot(Uri.fromFile(image),image);
        } catch (IOException error) {
            status("The screenshot could not be read. Choose it again.");
        }
    }
    private void processScreenshot(Uri uri,File temporary) {
        int port=state.getPairingPort();
        if (recognizingScreenshot || pairing!=null) {
            if (temporary!=null) temporary.delete();
            status("Pairing is already in progress."); return;
        }
        if (port<1 || port>65535 || pairingService.isEmpty()) {
            if (temporary!=null) temporary.delete();
            status("The pairing dialog is no longer active. Open its pairing code and take another screenshot."); return;
        }
        recognizingScreenshot=true; userOperation=true;
        status("Reading the pairing screenshot…");
        workers.execute(()-> {
            Bitmap bitmap=null;
            try {
                BitmapFactory.Options options=new BitmapFactory.Options(); options.inJustDecodeBounds=true;
                try (InputStream input=getContentResolver().openInputStream(uri)) { BitmapFactory.decodeStream(input,null,options); }
                if (options.outWidth<100 || options.outHeight<100 || (long)options.outWidth*options.outHeight>32000000)
                    throw new IOException("Unsupported screenshot dimensions");
                options.inJustDecodeBounds=false; options.inSampleSize=1;
                while ((long)(options.outWidth/options.inSampleSize)*(options.outHeight/options.inSampleSize)>4000000)
                    options.inSampleSize*=2;
                try (InputStream input=getContentResolver().openInputStream(uri)) { bitmap=BitmapFactory.decodeStream(input,null,options); }
                if (bitmap==null) throw new IOException("Could not decode screenshot");
                PairingScreenshot.Result result=PairingScreenshot.recognize(bitmap);
                if (closed) return;
                if (state.getPairingPort()!=port) throw new IOException("The pairing dialog changed. Take another screenshot");
                pair(port,result.code);
            } catch (Exception error) {
                status("Screenshot pairing: "+error.getMessage());
            } finally {
                if (bitmap!=null) bitmap.recycle();
                if (temporary!=null) {
                    boolean deleted=temporary.delete();
                    getSharedPreferences("diagnostics",MODE_PRIVATE).edit().putBoolean("screenshotDeleted",deleted).apply();
                }
                recognizingScreenshot=false;
            }
        });
    }
    private void pair(int port,String code) {
        if (screenshotFolderWatcher!=null) screenshotFolderWatcher.close();
        try {
            getSharedPreferences("diagnostics",MODE_PRIVATE).edit().remove("pairingError")
                    .putLong("pairingAttempt",System.currentTimeMillis()).apply();
            LocalAdb client=new LocalAdb(identity());
            pairing=client;
            status("Pairing with this phone…");
            try (LocalAdb ignored=client;
                 java.io.InputStream modules=getAssets().open("pair.json")) {
                client.pair(port,code,this::status,modules);
            }
            state.setPairingPort(0);
            getSharedPreferences("host",MODE_PRIVATE).edit().putBoolean("paired",true).apply();
            returnAfterPairing=true;
            status("Paired. Starting sharing…");
            main.post(() -> {
                if (closed) return;
                if (state.isRemoteAccessReady()) returnToApp();
                else requestSharing();
            });
        } catch (Exception error) {
            getSharedPreferences("diagnostics",MODE_PRIVATE).edit().putString("pairingError",stack(error)).apply();
            String detail=error instanceof ConnectException ? "The local pairing dialog is no longer accepting connections. Reopen its pairing code and try again." :
                    error instanceof EOFException ? "The phone closed the pairing exchange before confirming the key." :
                    error.getMessage()==null || error.getMessage().trim().isEmpty() ? error.getClass().getSimpleName() : error.getMessage();
            status("Pairing failed: "+detail);
        } finally { pairing=null; }
    }
    private void returnToApp() {
        if (!returnAfterPairing) return;
        returnAfterPairing=false;
        if (screenshotFolderWatcher!=null) screenshotFolderWatcher.close();
        workers.execute(() -> {
            try (LocalAdb client=new LocalAdb(identity())) {
                client.returnToApp(state.getConnectionPort(), getPackageName());
            } catch (Exception error) {
                status("Remote access is ready. Could not return to Relay Remote: "+error.getMessage());
            }
        });
    }
    private void requestSharing() {
        main.removeCallbacks(retrySharing);
        sharingWanted=true;
        if (helper!=null) return;
        if (!getSharedPreferences("host",MODE_PRIVATE).getBoolean("paired",false)) {
            userOperation=false;
            status("Set up remote access: enable Wireless debugging, then take a screenshot of its pairing code if needed.");
        } else if (state.getConnectionPort()==0) status("Waiting for Wireless debugging…");
        else startHelper();
    }
    private void startHelper() {
        userOperation=true;
        if (helper!=null) { status("Sharing is already running. Stop sharing before changing display mode."); return; }
        if (state.getConnectionPort()==0) { status("No local ADB connection port yet. Enable Wireless debugging."); return; }
        SharedPreferences preferences=getSharedPreferences("host",MODE_PRIVATE);
        String mode=preferences.getString("mode","mirror");
        String[] size=preferences.getString("resolution","2560x1440").split("x");
        JSONObject configuration=new JSONObject();
        try {
            configuration.put("mode",mode).put("width",Integer.parseInt(size[0])).put("height",Integer.parseInt(size[1]))
                    .put("density",Integer.parseInt(preferences.getString("density","160"))).put("ownerUid",Process.myUid())
                    .put("port",5902).put("username",SharingIdentity.INSTANCE.name(this)).put("password",SharingIdentity.INSTANCE.password(this))
                    .put("deviceInfo",DeviceIdentity.snapshot(this));
        } catch (JSONException | SocketException error) { throw new IllegalArgumentException("Invalid sharing configuration",error); }
        HelperConnection client;
        try { client=new HelperConnection(); }
        catch (IOException error) { status("Cannot open sharing control: "+error.getMessage()); return; }
        helper=client;
        workers.execute(() -> runHelper(client,mode,configuration.toString()));
    }
    private void runHelper(HelperConnection client,String mode,String configuration) {
        // This invocation owns its advertisement; a replacement cannot be
        // cleared by the previous helper's delayed completion.
        DesktopAdvertisement[] publication=new DesktopAdvertisement[1];
        boolean pairingRejected=false;
        try {
            status("mirror".equals(mode) ? "Starting phone mirroring…" : "Starting the independent display…");
            client.run(new LocalAdb(identity()),state.getConnectionPort(),getApplicationInfo().sourceDir,configuration,line -> {
                if (helper!=client || !line.startsWith("RELAY_REMOTE=")) return;
                try {
                    JSONObject message=new JSONObject(line.substring(line.indexOf('=')+1));
                    if (message.has("error")) getSharedPreferences("diagnostics",MODE_PRIVATE).edit()
                            .putString("helperError",message.getString("error")).apply();
                    if (message.optBoolean("listening")) {
                        state.setRemoteAccessReady(true);
                        main.post(() -> {
                            if (!closed && helper==client) returnToApp();
                        });
                        publication[0]=new DesktopAdvertisement(this,5902,error ->
                                status("Desktop is listening on port 5902; network advertisement failed ("+error+")."));
                        advertisement=publication[0];
                    }
                    String detail=message.optString("status","Helper responded.");
                    state.setSharingStatus(detail);
                    status(detail);
                } catch (JSONException error) { throw new IllegalArgumentException("Invalid helper status record",error); }
            });
        } catch (Exception error) {
            if (helper==client) {
                if (error instanceof LocalAdb.PairingRejectedException) {
                    pairingRejected=true;
                    getSharedPreferences("host",MODE_PRIVATE).edit().putBoolean("paired",false).apply();
                    status(error.getMessage());
                } else status("Helper stopped: "+error.getMessage());
            }
        }
        finally {
            client.close();
            if (publication[0]!=null) publication[0].close();
            if (advertisement==publication[0]) advertisement=null;
            final boolean retry = !pairingRejected;
            main.post(() -> {
                // A replaced helper cannot restart or clear its successor.
                if (helper!=client) return;
                helper=null;
                state.setRemoteAccessReady(false);
                state.setSharingStatus("Sharing stopped.");
                if (!closed && sharingWanted && retry) {
                    status("Sharing interrupted. Retrying…");
                    main.removeCallbacks(retrySharing);
                    main.postDelayed(retrySharing,5000);
                }
            });
        }
    }
    @Override public void onDestroy() {
        if (screenshotFolderWatcher!=null) screenshotFolderWatcher.close();
        closed=true;
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(addressChanges);
        state.setRemoteAccessReady(false);
        main.removeCallbacks(retrySharing);
        if (advertisement!=null) advertisement.close();
        advertisement=null;
        if (pairing!=null) pairing.close();
        if (helper!=null) helper.close();
        for (NsdManager.DiscoveryListener listener : listeners) {
            try { discovery.stopServiceDiscovery(listener); }
            catch (IllegalArgumentException ignored) { /* Already stopped by NSD. */ }
        }
        if (Build.VERSION.SDK_INT>=34) for (NsdManager.ServiceInfoCallback watcher : new ArrayList<>(serviceWatchers.values()))
            discovery.unregisterServiceInfoCallback(watcher);
        serviceWatchers.clear();
        workers.shutdownNow();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    private static String stack(Exception error) {
        StringWriter text=new StringWriter();
        error.printStackTrace(new PrintWriter(text));
        return text.toString();
    }
}
