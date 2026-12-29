package com.thingcontrol.relayremote;

import android.content.Context;
import android.content.SharedPreferences;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Collections;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** App identity and actual local interfaces, disclosed only after authentication. */
public final class DeviceIdentity {
    public static JSONObject snapshot(Context context) throws JSONException, SocketException {
        SharedPreferences preferences=context.getSharedPreferences("host",Context.MODE_PRIVATE);
        String id=preferences.getString("deviceId",null);
        if (id==null) { id=UUID.randomUUID().toString(); preferences.edit().putString("deviceId",id).apply(); }
        JSONArray addresses=new JSONArray();
        for (NetworkInterface network:Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!network.isUp()) continue;
            for (InetAddress address:Collections.list(network.getInetAddresses())) {
                if (!(address instanceof Inet4Address) || address.isLoopbackAddress() || address.isLinkLocalAddress()) continue;
                if (addresses.length()>=16) break;
                String name=network.getName();
                addresses.put(new JSONObject().put("address",address.getHostAddress())
                    .put("vpn",name.startsWith("tun") || name.startsWith("tailscale")));
            }
        }
        return new JSONObject().put("id",id).put("addresses",addresses);
    }
}
