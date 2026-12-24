import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland

// Relay owns this helper and its private Unix socket. Losing the connection
// removes every strip, including when Relay crashes or reloads.
ShellRoot {
    id: root
    property var edges: []
    property var sleeping: []
    property var bounds: [0, 0]
    property string screenName: ""
    property var targetScreen: Quickshell.screens.find(s => s.name === screenName)
        ?? Quickshell.screens.find(s => s.x === bounds[0] && s.y === bounds[1]) ?? null
    Socket {
        id: channel
        path: Quickshell.env("RELAY_EDGE_SOCKET")
        connected: true
        onConnectionStateChanged: { if (!connected) Qt.quit() }
        onError: Qt.quit()
        parser: SplitParser {
            onRead: data => {
                const state = JSON.parse(data)
                root.bounds = state.bounds
                root.screenName = state.screenName || ""
                root.sleeping = state.sleeping || []
                if (JSON.stringify(root.edges) !== JSON.stringify(state.edges)) root.edges = state.edges
            }
        }
    }
    // Also exit if startup cannot establish a connection.
    Timer { interval: 5000; running: true; onTriggered: { if (!channel.connected) Qt.quit() } }
    Variants {
        model: root.targetScreen ? root.edges : []
        PanelWindow {
            id: strip
            required property string modelData
            property bool vertical: modelData === "left" || modelData === "right"
            screen: root.targetScreen
            anchors {
                left: strip.modelData === "left" || !strip.vertical
                right: strip.modelData === "right" || !strip.vertical
                top: strip.modelData === "top" || strip.vertical
                bottom: strip.modelData === "bottom" || strip.vertical
            }
            implicitWidth: 6
            implicitHeight: 6
            color: root.sleeping.includes(modelData) ? "#ff9500" : "#ff3b30"
            exclusionMode: ExclusionMode.Ignore
            WlrLayershell.layer: WlrLayer.Overlay
            WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
            WlrLayershell.namespace: "nicotine-relay-edge"
            MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                id: pointer
                // Let initial mapping settle before accepting entry. A pointer
                // already inside must leave before this strip can activate.
                property bool armed: false
                Timer {
                    interval: 100
                    running: true
                    onTriggered: pointer.armed = !pointer.containsMouse
                }
                onExited: {
                    channel.write("leave " + strip.modelData + "\n")
                    channel.flush()
                    armed = true
                }
                onEntered: {
                    if (armed) {
                        channel.write("enter " + strip.modelData + "\n")
                        channel.flush()
                        armed = false
                    }
                }
            }
        }
    }
}
