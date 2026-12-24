// A reconnect or a new viewer must use the same deadline as the old viewer.
export class AwakeHistory {
  constructor(saved, persist) {
    this.activity = new Map(Object.entries(saved || {}).filter(([,time]) => Number.isSafeInteger(time) && time > 0));
    this.persist = persist;
    this.lastSave = 0;
  }
  connected(id, now = Date.now()) {
    if (!this.activity.has(id)) this.input(id, now);
    return this.activity.get(id);
  }
  input(id, time) {
    if (!Number.isSafeInteger(time) || time <= 0 || time <= (this.activity.get(id) || 0)) return;
    this.activity.set(id, time);
    this.dirty = true;
    this.flush();
  }
  flush(force = false) {
    const now = Date.now();
    if (!this.dirty || (!force && now - this.lastSave < 60000)) return;
    this.persist(Object.fromEntries(this.activity));
    this.lastSave = now;
    this.dirty = false;
  }
}
