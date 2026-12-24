import {Java} from '../../../js/jni/java.js';

const manager = Java.type('android/content/ClipboardManager');
const data = Java.type('android/content/ClipData');
const listenerSignature = '(Landroid/content/ClipboardManager$OnPrimaryClipChangedListener;)V';

export function openClipboard(changed) {
    const service = Java.type('android/content/Context').method('getSystemService',
        '(Ljava/lang/String;)Ljava/lang/Object;')(Java.host, 'clipboard');
    const listener = Java.proxy(['android/content/ClipboardManager$OnPrimaryClipChangedListener'], changed);
    try {
        manager.method('addPrimaryClipChangedListener', listenerSignature)(service, listener.object);
    } catch (error) {
        listener.close();
        Java.release(service);
        throw error;
    }
    return {
        read() {
            const clip = manager.method('getPrimaryClip', '()Landroid/content/ClipData;')(service);
            if (!clip) return null;
            let item, value;
            try {
                item = data.method('getItemAt', '(I)Landroid/content/ClipData$Item;')(clip, 0);
                value = Java.type('android/content/ClipData$Item').method('getText', '()Ljava/lang/CharSequence;')(item);
                if (!value || typeof value === 'string') return value;
                return Java.type('java/lang/Object').method('toString', '()Ljava/lang/String;')(value);
            } finally {
                if (value && typeof value !== 'string') Java.release(value);
                if (item) Java.release(item);
                Java.release(clip);
            }
        },
        write(value) {
            const clip = data.staticMethod('newPlainText',
                '(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Landroid/content/ClipData;')('Relay', value);
            try { manager.method('setPrimaryClip', '(Landroid/content/ClipData;)V')(service, clip); }
            finally { Java.release(clip); }
        },
        close() {
            try { manager.method('removePrimaryClipChangedListener', listenerSignature)(service, listener.object); }
            finally { listener.close(); Java.release(service); }
        }
    };
}
