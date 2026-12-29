package com.thingcontrol.relayremote;

/** Current service state read by the JavaScript UI; settings remain persisted. */
public final class HostState {
    public static final HostState INSTANCE = new HostState();
    private volatile String status = "Ready to set up local ADB.";
    private volatile String sharingStatus = "";
    private volatile boolean remoteAccessReady;
    public boolean isRemoteAccessReady() { return remoteAccessReady; }
    public void setRemoteAccessReady(boolean value) { remoteAccessReady = value; }
    private volatile int pairingPort;
    private volatile int connectionPort;
    private HostState() {}
    public String getStatus() { return status; }
    public void update(String text) { status = text; }
    public String getSharingStatus() { return sharingStatus; }
    public void setSharingStatus(String value) { sharingStatus = value; }
    public int getPairingPort() { return pairingPort; }
    public void setPairingPort(int value) { pairingPort = value; }
    public int getConnectionPort() { return connectionPort; }
    public void setConnectionPort(int value) { connectionPort = value; }
}
