import QtQuick 6.0
import QtQuick.Window 6.0
import QtWebEngine 6.0

Window {
    visible: false
    WebEngineView { visible: false }
    // A distinct exit status confirms that the QML document was instantiated.
    Component.onCompleted: Qt.exit(42)
}
