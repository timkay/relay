import { cropBackgroundRGB } from './crop-background.js';
import { GtkStyledWindow } from '../../../js/nicotine/styled-window/gtk.js';

// A crop has its own native window. Only the WebKit widget moves: the remote
// connection, JavaScript context and decoder remain the same throughout.
export class GtkCropShells {
  constructor(adapter, viewer) {
    this.adapter = adapter;
    this.viewer = viewer;
    this.desktop = viewer.window;
    this.desktopControls = this.controls();
    this.active = false;
  }
  controls() {
    const viewer = this.viewer;
    return {cropHeader:viewer.cropHeader, displayModeButtons:viewer.displayModeButtons,
      displayModeControls:viewer.displayModeControls, cropNativeSizeButton:viewer.cropNativeSizeButton};
  }
  isCropWindow(window) {
    return this.window && Native.address(window) === Native.address(this.window);
  }
  create(crop) {
    const adapter = this.adapter, gtk = adapter.gtk, viewer = this.viewer;
    const window = this.window = gtk.ptr.gtk_window_new(0);
    this.crop = crop;
    gtk.void.gtk_window_set_title(window, crop.title);
    gtk.void.gtk_window_set_wmclass(window, 'relay-remote', 'NicotineRelayRemote');
    gtk.void.gtk_window_set_decorated(window, 1);
    gtk.void.gtk_window_set_resizable(window, 1);
    gtk.void.gtk_window_set_focus_on_map(window, 0);
    gtk.void.gtk_window_set_default_size(window, crop.state.width, crop.state.height);
    const visual = adapter.gdk.ptr.gdk_screen_get_rgba_visual(gtk.ptr.gtk_widget_get_screen(window));
    if (!Native.isNull(visual)) gtk.void.gtk_widget_set_visual(window, visual);
    const icon = gtk.ptr.gtk_window_get_icon(this.desktop);
    if (!Native.isNull(icon)) gtk.void.gtk_window_set_icon(window, icon);
    adapter.createCropHeader(viewer, window);
    this.cropControls = this.controls();
    // Pause this native crop with the app theme background while the same
    // WebView renders the full desktop. No retained image or second decoder.
    this.placeholder = gtk.ptr.gtk_drawing_area_new();
    adapter.objects.ptr.g_object_ref_sink(this.placeholder);
    const cairo = Native.library('libcairo.so.2');
    adapter.connect(this.placeholder, 'draw', 'i32', [null,null,null], (_widget, context) => {
      const [red, green, blue] = cropBackgroundRGB(viewer);
      cairo.void.cairo_set_source_rgb(context, red / 255.0, green / 255.0, blue / 255.0);
      cairo.void.cairo_paint(context);
      return 1;
    });
    adapter.bindViewerWindowInput(viewer, window);
    gtk.void.gtk_widget_add_events(window, 32768);
    for (const signal of ['map-event','unmap-event','window-state-event'])
      adapter.connect(window, signal, 'i32', [null,null,null], () => {
        if (this.active) viewer.refreshNativeVisibility?.();
        return 0;
      });
    adapter.connect(window, 'configure-event', 'i32', [null,null,null], () => {
      if (!this.crop || this.crop.initialContent) return 0;
      const x = new Int32Array(1), y = new Int32Array(1);
      const width = new Int32Array(1), height = new Int32Array(1);
      gtk.void.gtk_window_get_position(window, x.buffer, y.buffer);
      gtk.void.gtk_window_get_size(window, width.buffer, height.buffer);
      Object.assign(this.crop.state, {width:width[0], height:height[0]});
      if (this.crop.windowCapabilities.restorePosition)
        Object.assign(this.crop.state, {x:x[0], y:y[0]});
      this.crop.save();
      return 0;
    });
    gtk.void.gtk_widget_realize(window);
  }
  moveWeb(window) {
    const {gtk, objects} = this.adapter, viewer = this.viewer;
    const parent = gtk.ptr.gtk_widget_get_parent(viewer.web);
    if (!Native.isNull(parent) && Native.address(parent) === Native.address(window)) return;
    viewer.setKeyboardCapture(false);
    // Removing a GTK child drops its parent reference. Retain the same widget
    // until its new parent owns it; never destroy or recreate its WebView.
    objects.ptr.g_object_ref(viewer.web);
    if (!Native.isNull(parent)) gtk.void.gtk_container_remove(parent, viewer.web);
    viewer.window = window;
    gtk.void.gtk_container_add(window, viewer.web);
    objects.void.g_object_unref(viewer.web);
    if (viewer.styledWindow) {
      const previous = viewer.styledWindow.native;
      if (previous?.callback)
        objects.g_signal_handlers_disconnect_matched(viewer.web, 8, 0, 0, null, previous.callback, null);
      viewer.styledWindow.native = new GtkStyledWindow(viewer, window, viewer.web);
    }
    gtk.void.gtk_widget_show(viewer.web);
  }
  activate(crop) {
    const {gtk} = this.adapter;
    // 1:1 can request a new size/origin while this crop is already active.
    // That is a layout request, not a return from the desktop.
    if (this.active && this.crop === crop) return false;
    if (this.crop && this.crop !== crop) this.close(this.crop);
    const resumed = Boolean(this.window);
    if (!this.window) this.create(crop);
    if (resumed) {
      const width = new Int32Array(1), height = new Int32Array(1);
      gtk.void.gtk_window_get_size(this.window, width.buffer, height.buffer);
      // Paused windows can still be resized. Keep their current native frame
      // instead of restoring dimensions from before fullscreen entry.
      crop.initialContent = {width:width[0], height:height[0]};
      crop.contentSize = {...crop.initialContent};
      crop.initialResizeRequested = true;
    }
    const parent = gtk.ptr.gtk_widget_get_parent(this.placeholder);
    if (!Native.isNull(parent)) gtk.void.gtk_container_remove(parent, this.placeholder);
    this.active = true;
    Object.assign(this.viewer, this.cropControls);
    this.moveWeb(this.window);
    gtk.void.gtk_widget_set_sensitive(this.cropControls.cropNativeSizeButton, 1);
    gtk.void.gtk_widget_hide(this.desktop);
    return resumed;
  }
  deactivate(retain) {
    const {gtk} = this.adapter;
    this.active = false;
    this.viewer.pendingCropWindow = null;
    Object.assign(this.viewer, this.desktopControls);
    this.moveWeb(this.desktop);
    if (retain) {
      gtk.void.gtk_container_add(this.window, this.placeholder);
      gtk.void.gtk_widget_show(this.placeholder);
      gtk.void.gtk_widget_set_sensitive(this.cropControls.cropNativeSizeButton, 0);
    } else this.close(this.crop);
  }
  closeRequested() {
    if (!this.crop || this.crop.closed) return;
    // The paused crop must close itself, never the fullscreen session which
    // currently owns the WebView and its input handlers.
    this.crop.manager.close(this.crop.record.id);
  }
  close(crop) {
    if (!this.window || this.crop !== crop) return;
    if (this.active) this.deactivate(true);
    this.adapter.gtk.void.gtk_widget_destroy(this.window);
    this.adapter.objects.void.g_object_unref(this.placeholder);
    this.window = null;
    this.placeholder = null;
    this.crop = null;
    this.cropControls = null;
  }
  dispose() { if (this.crop) this.close(this.crop); }
}
