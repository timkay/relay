// Optional installed Qt WebEngine host for one remote desktop. The layout UI
// remains in GTK. Only bounded window commands cross the console bridge.
import QtQuick
import QtQuick.Window
import QtWebEngine
import QtQuick.Controls
Window {
    id: root
    title: /* relay:title */ "Relay remote"
    property url pageUrl: /* relay:url */ "about:blank"
    property bool sourceCrop: false
    property bool cropExists: false
    readonly property var activeShell: sourceCrop ? root : desktopShell
    property bool windowed: false
    readonly property int chromeHeight: 40
    property real aspectRatio: 0
    property bool cropTop: false
    property bool startup: false
    property string displayMode: "local"
    property bool fitAvailable: true
    property bool cropNativeSizeDisabled: false
    property bool applyingGeometry: false
    width: 640
    height: 360
    visible: false
    color: "#000000"
    // Two native shells share one WebEngineView and its existing decoder.
    // The crop stays mapped while its content is presented by the desktop.
    flags: Qt.FramelessWindowHint | Qt.Window
    Timer {
        id: backgroundMapTimer
        interval: 300
        property var targetWindow: root
        onTriggered: {
            targetWindow.flags = Qt.FramelessWindowHint | Qt.Window
            web.runJavaScript("window.relayWindowHost?.postMessage(JSON.stringify({action:'window-background-mapped'}))")
        }
    }
    function action(id) { web.runJavaScript("document.getElementById(" + JSON.stringify(id) + ")?.click()") }
    function post(message) {
        web.runJavaScript("window.relayWindowHost?.postMessage(" + JSON.stringify(JSON.stringify(message)) + ")")
    }
    function publishVisibility() {
        post({action:"window-visibility", shell:"crop", minimized:visibility === Window.Minimized, maximized:visibility === Window.Maximized,
            visible:visible && visibility !== Window.Minimized && visibility !== Window.Hidden})
    }
    onVisibleChanged: publishVisibility()
    onVisibilityChanged: publishVisibility()
    function geometry() {
        if (cropExists && !applyingGeometry && (!windowed || visibility === Window.Windowed))
            post({action:"crop-shell-geometry",frame:{x:Math.round(x),y:Math.round(y),width:Math.round(width),height:Math.round(height)}})
    }
    onXChanged: geometry()
    onYChanged: geometry()
    onWidthChanged: geometry()
    onHeightChanged: geometry()
    function setContentSize(contentWidth, contentHeight) {
        // The compositor limits the whole window to the work area. Fit both
        // dimensions together before adding chrome, so it cannot trim one axis.
        const scale = Math.min(1, Screen.desktopAvailableWidth/contentWidth,
            Math.max(1,Screen.desktopAvailableHeight-root.chromeHeight)/contentHeight)
        width = Math.round(contentWidth*scale)
        height = Math.round(contentHeight*scale)+root.chromeHeight
    }
    property var resizeStart: null
    function beginResize(edges, point) {
        if (Qt.platform.pluginName.indexOf("wayland") === 0) {
            startSystemResize(edges)
            return
        }
        resizeStart = {edges:edges, px:point.x, py:point.y, x:x, y:y, width:width, height:height}
    }
    function resizeWindow(point) {
        const start = resizeStart
        if (!start) return
        const horizontal = start.edges & (Qt.LeftEdge | Qt.RightEdge)
        const vertical = start.edges & (Qt.TopEdge | Qt.BottomEdge)
        let w = start.width + (horizontal ? (start.edges & Qt.LeftEdge ? -1 : 1) * (point.x-start.px) : 0)
        let h = start.height + (vertical ? (start.edges & Qt.TopEdge ? -1 : 1) * (point.y-start.py) : 0)
        if (aspectRatio > 0) {
            if (horizontal) h = Math.round(w/aspectRatio) + root.chromeHeight
            else w = Math.round((h-root.chromeHeight)*aspectRatio)
        }
        w = Math.max(100,w); h = Math.max(100,h)
        applyingGeometry = true
        width=w; height=h
        if (start.edges & Qt.LeftEdge) x=start.x+start.width-w
        if (start.edges & Qt.TopEdge) y=start.y+start.height-h
        applyingGeometry = false
        geometry()
    }
    Rectangle {
        id: header
        visible: root.cropExists && !root.windowed
        height: visible ? 40 : 0
        width: parent.width
        color: "#000000"
        Text {
            anchors.left: parent.left; anchors.leftMargin: 10
            anchors.right: displayModes.visible ? displayModes.left : nativeSizeButton.left
            anchors.rightMargin: 6; anchors.verticalCenter: parent.verticalCenter
            text: root.title; color: "white"; elide: Text.ElideRight
        }
        MouseArea { anchors.fill: parent; onPressed: root.startSystemMove() }
        Rectangle {
            id: displayModes
            visible: root.windowed
            width: 49.6; height: 20.8
            color: "transparent"; radius: 3.2
            border.width: 0.8; border.color: "#666666"
            anchors.right: closeButton.left; anchors.rightMargin: 8; anchors.verticalCenter: parent.verticalCenter
            Row {
            anchors.centerIn: parent
            Repeater {
                model: ["local", "fit"]
                Button {
                    required property string modelData
                    width: 24; height: 19.2; padding: 1.6
                    focusPolicy: Qt.NoFocus
                    enabled: modelData === "local" || root.fitAvailable
                    onClicked: root.action("display-" + modelData)
                    Accessible.name: modelData === "local" ? "Local resolution" : "Fit image to window"
                    ToolTip.visible: hovered
                    ToolTip.text: modelData === "local" ? "Local: request remote to match window resolution" : "Fit: scale remote desktop to window"
                    background: Rectangle {
                        color: root.displayMode === parent.modelData ? "#36554f" : parent.hovered ? "#222222" : "transparent"
                        radius: 3
                        Rectangle {
                            width: parent.width / 2; height: parent.height
                            x: modelData === "local" ? parent.width / 2 : 0
                            color: parent.color
                        }
                    }
                    contentItem: Image {
                        opacity: parent.enabled ? 1 : 0.4
                        source: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
                            (parent.modelData === "fit" ? '<path d="m4 4 6 6m-5 0h5V5m10 15-6-6m0 5v-5h5"/>' : '<path d="M9 9 4 4m0 5V4h5m6 11 5 5m-5 0h5v-5"/>') + '</svg>')
                    }
                }
            }
            }
        }
        Button {
            id: nativeSizeButton; text: "1:1"; visible: !root.windowed; enabled: root.sourceCrop && !root.cropNativeSizeDisabled
            width: 40; height: 32; focusPolicy: Qt.NoFocus
            anchors.right: closeButton.left; anchors.verticalCenter: parent.verticalCenter
            onClicked: root.action("crop-native-size")
            Accessible.name: "Show crop at native resolution"
            ToolTip.visible: hovered; ToolTip.text: "Show crop at native resolution"
            contentItem: Text { text: "1:1"; color: parent.enabled ? "white" : "#888888"; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
            background: Rectangle { color: parent.hovered ? "#222222" : "transparent" }
        }
        Button { id: closeButton; text: "×"; width: 40; height: 40; anchors.right: parent.right; onClicked: root.close()
            contentItem: Text { text: "×"; color: "white"; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
            background: Rectangle { color: parent.hovered ? "#222222" : "#000000" }
        }

    }
    Rectangle {
        id: cropContent
        color: "transparent"
        anchors.left: parent.left; anchors.right: parent.right
        anchors.top: header.bottom; anchors.bottom: parent.bottom
    }
    Window {
        id: desktopShell
        transientParent: null
        title: root.title + " · Desktop"
        width: 640; height: 360; visible: false; color: "transparent"
        flags: Qt.FramelessWindowHint | Qt.Window
        function publishVisibility() {
            root.post({action:"window-visibility",shell:"desktop",
                visible:visible && visibility !== Window.Minimized && visibility !== Window.Hidden})
        }
        onVisibleChanged: publishVisibility()
        onVisibilityChanged: publishVisibility()
        onActiveChanged: root.post({action:"window-focus",shell:"desktop",active:active})
        onClosing: event => {
            event.accepted = false
            root.post({action:"window-close",shell:"desktop"})
        }
        Item { id: desktopContent; anchors.fill: parent }
    }
    WebEngineProfile { id: privateProfile; offTheRecord: true }
    WebEngineView {
        id: web
        parent: desktopContent
        anchors.fill: parent
        profile: privateProfile
        settings.playbackRequiresUserGesture: false
        backgroundColor: root.sourceCrop ? "#000000" : "transparent"
        url: root.pageUrl
        focus: true
        Keys.onShortcutOverride: event => { event.accepted = true }
        onNavigationRequested: request => {
            request.action = request.url.toString() === root.pageUrl.toString()
                ? WebEngineNavigationRequest.AcceptRequest : WebEngineNavigationRequest.IgnoreRequest
        }
        onRenderProcessTerminated: function(status, code) {
            console.warn("Relay Qt renderer terminated: status=" + status + " exitCode=" + code)
            root.visible = false; desktopShell.visible = false
            Qt.exit(1) // Notify the owner through process exit, without page JavaScript.
        }
        onJavaScriptConsoleMessage: function(level, message, line, source) {
            if (!message.startsWith("relay-window:")) {
                console.warn("Relay Qt JS level=" + level + " line=" + line + ": " + message.slice(0, 500))
                return
            }
            const command = JSON.parse(message.slice(13))
            root.applyingGeometry = true
            if (command.cropBackground !== undefined) cropContent.color = command.cropBackground
            if (command.closeCrop) { root.cropExists = false; root.visible = false }
            if (command.sourceCrop !== undefined) {
                root.sourceCrop = command.sourceCrop
                root.cropExists = command.sourceCrop || command.preserveCrop === true
                web.parent = command.sourceCrop ? cropContent : desktopContent
                if (command.sourceCrop) desktopShell.visible = false
                else if (!root.cropExists) root.visible = false
            }
            const shell = root.activeShell
            if (command.aspectRatio !== undefined) root.aspectRatio = command.aspectRatio
            if (command.windowed !== undefined) root.windowed = command.windowed
            if (command.frame) {
                shell.x=command.frame.x; shell.y=command.frame.y
                if (root.sourceCrop) root.setContentSize(command.frame.width,command.frame.height-root.chromeHeight)
                else { shell.width=command.frame.width; shell.height=command.frame.height }
            }
            if (command.contentSize) root.setContentSize(command.contentSize.width,command.contentSize.height)
            if (root.sourceCrop && command.cropLayoutGeneration !== undefined && (command.frame || command.contentSize || command.cropSizeQuery)) {
                const applied = {action:"crop-size-applied",generation:command.cropLayoutGeneration,
                    width:Math.round(root.width),height:Math.round(root.height-root.chromeHeight)}
                web.runJavaScript("window.relayWindowHost?.postMessage(" + JSON.stringify(JSON.stringify(applied)) + ")")
            }
            if (command.settings) {
                root.cropTop=command.settings.top; root.startup=command.settings.startup
                root.displayMode=command.settings.displayMode || "local"
                root.fitAvailable=command.settings.fitAvailable !== false
                root.cropNativeSizeDisabled=command.settings.cropNativeSizeDisabled === true
            }
            // X11 owns placement/fullscreen. No delayed browser command may
            // replay an old slide position after the native window has arrived.
            if (command.opaque !== undefined) shell.opacity = command.opaque ? 1 : 0
            if (command.backgroundMap && command.visible && !shell.visible) {
                // Let the window manager finish mapping the background
                // window before enabling normal click-to-focus behavior.
                shell.flags = Qt.FramelessWindowHint | Qt.Window | Qt.WindowDoesNotAcceptFocus
                shell.visible = true
                backgroundMapTimer.targetWindow = shell
                backgroundMapTimer.restart()
            } else {
                if (command.visible !== undefined && !command.presentation?.minimized) shell.visible = command.visible
                if (command.backgroundMap)
                    web.runJavaScript("window.relayWindowHost?.postMessage(JSON.stringify({action:'window-background-mapped'}))")
            }
            if (command.presentation?.maximized) shell.showMaximized()
            if (command.minimize || command.presentation?.minimized) shell.showMinimized()
            if (command.maximize) {
                if (shell.visibility === Window.Maximized) shell.showNormal()
                else shell.showMaximized()
            }
            if (command.drag) shell.startSystemMove()
            if (command.focus) { shell.requestActivate(); web.forceActiveFocus() }
            if (command.close) Qt.quit()
            root.applyingGeometry = false
            if (command.visibilityPing) shell.publishVisibility()
            if (command.frame || command.contentSize) Qt.callLater(root.geometry)
            // The page applies its crop after the native window is exposed.
            // Its viewport acknowledgement completes that layout; schedule a
            // frame even when the requested size has not changed.
            if (command.redraw || command.frame || command.contentSize || command.visible === true)
                Qt.callLater(shell.update)
        }
    }
    // A frameless remote still behaves like a regular resizable window. Edge
    // targets stay outside its desktop input except for the narrow frame.
    Repeater {
        model: root.cropExists ? [
            {edges:Qt.LeftEdge, cursor:Qt.SizeHorCursor},
            {edges:Qt.RightEdge, cursor:Qt.SizeHorCursor},
            {edges:Qt.TopEdge, cursor:Qt.SizeVerCursor},
            {edges:Qt.BottomEdge, cursor:Qt.SizeVerCursor},
            {edges:Qt.LeftEdge|Qt.TopEdge, cursor:Qt.SizeFDiagCursor},
            {edges:Qt.RightEdge|Qt.TopEdge, cursor:Qt.SizeBDiagCursor},
            {edges:Qt.LeftEdge|Qt.BottomEdge, cursor:Qt.SizeBDiagCursor},
            {edges:Qt.RightEdge|Qt.BottomEdge, cursor:Qt.SizeFDiagCursor}
        ] : []
        MouseArea {
            required property var modelData
            readonly property bool horizontalEdge: !!(modelData.edges & (Qt.LeftEdge|Qt.RightEdge))
            readonly property bool verticalEdge: !!(modelData.edges & (Qt.TopEdge|Qt.BottomEdge))
            readonly property bool corner: horizontalEdge && verticalEdge
            width: corner ? 12 : horizontalEdge ? 5 : Math.max(0,root.width-24)
            height: corner ? 12 : verticalEdge ? 5 : Math.max(0,root.height-24)
            x: modelData.edges & Qt.RightEdge ? root.width-width : horizontalEdge ? 0 : 12
            y: modelData.edges & Qt.BottomEdge ? root.height-height : verticalEdge ? 0 : 12
            cursorShape: modelData.cursor
            onPressed: mouse => root.beginResize(modelData.edges, mapToGlobal(mouse.x,mouse.y))
            onPositionChanged: mouse => { if (pressed) root.resizeWindow(mapToGlobal(mouse.x,mouse.y)) }
            onReleased: { root.resizeStart=null; root.geometry() }
            onCanceled: root.resizeStart=null
        }
    }
    onActiveChanged: root.post({action:"window-focus",shell:"crop",active:active})
    onClosing: event => {
        event.accepted = false
        root.post({action:"window-close",shell:"crop"})
    }
}
