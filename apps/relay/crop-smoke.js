// Local-only native crop exercise. No remote host or credentials are read.
import { WebViewWindow } from '../../js/nicotine/webview-window.js';
import { Adapter } from './windows/desktop.js';
import { Network } from './connections/network.js';
import { WebSocketBridge } from './connections/websocket.js';
import { CropWindows } from './remote/crop-window.js';
import { File } from '../../js/nicotine/file.js';

class CropSmoke extends WebViewWindow {
  constructor() {
    super({adapter:new Adapter(),id:'relay-crop-smoke',identifier:'com.thingcontrol.relay.crop-smoke',
      title:'Relay crop smoke test',url:'http://127.0.0.1/',page:()=>{},documentHTML:'',decorated:true,reload:false,profile:true});
    this.samples=new Map();
    this.resized=new Set();
  }
  get argumentDefinitions() {
    return {...super.argumentDefinitions,restore:{foreground:true,help:'Verify crops saved by the previous smoke process'},interactive:{foreground:true,help:'Keep local crops open for a native resize drag'}};
  }
  run() {
    this.prepare();
    this.network=new Network(this);this.network.bridge=new WebSocketBridge(this.network);
    this.homeURL=this.network.bridge.origin+'/';this.origin=this.network.bridge.origin;
    this.documentHTML = '<!doctype html><canvas id="desktop" width="800" height="600"></canvas><script>' +
      new File('./remote/crop-stream.js').text() + `
      const canvas=document.getElementById('desktop'),ctx=canvas.getContext('2d');
      ctx.fillStyle='#e02030';ctx.fillRect(0,0,400,300);ctx.fillStyle='#2040e0';ctx.fillRect(400,300,400,300);
      const publishers=new Map();
      window.relayViewerReceive=message=>{
        if(message.cropPublish) { const v=message.cropPublish;publishers.set(v.id,new RelayCropStream.Publisher(v.url,v.bounds,()=>({canvas}),()=>{})); }
        if(message.cropClose) {publishers.get(message.cropClose)?.close();publishers.delete(message.cropClose);}
      };
      const host=action=>window.webkit.messageHandlers.windowAction.postMessage(JSON.stringify({action}));
      setTimeout(()=>host('loaded'),100);setInterval(()=>host('poll'),100);${this.options.interactive?'':'setTimeout(()=>host("timeout"),15000);'}
      </script>`;
    try { this.adapter.runWebView(this); }
    finally { this.closing=true;this.crops?.shutdown();this.adapter.closeRelayWindows?.();this.network?.shutdown(); }
  }
  notify() {}
  send() {}
  logProtocol() {}
  handleMessage(text) {
    const message=JSON.parse(text);
    if(message.action==='loaded') {
      this.crops=new CropWindows(this);
      this.owner={computer:{id:'local-smoke',name:'Local smoke'},size:{width:800,height:600},send:value=>this.evaluate(`relayViewerReceive(${JSON.stringify(value)})`)};
      if(this.options.restore) {
        this.check(this.crops.records.length===1,'Previous smoke selected one crop');
        this.stage='restored';
        this.crops.restore(this.owner);
      } else {
        // This fixture exercises independent pinned WebViews, not the source
        // decoder's window transition. Its local page only publishes pixels.
        for (const bounds of [{x:0,y:0,width:400,height:300},{x:400,y:300,width:400,height:300}]) {
          const record={id:this.network.bridge.crypto.token().slice(0,16),computer:this.owner.computer.id,bounds,scale:0.75,pinned:true};
          this.crops.records.push(record);this.crops.open(this.owner,record);
        }
        this.crops.save();
      }
      for(const crop of this.crops.windows.values()) {
        this.observe(crop);
      }
    } else if(message.action==='poll') {
      this.network?.poll();
      for(const crop of this.crops?.windows.values()||[]) crop.evaluate(`
        (()=>{const c=document.getElementById('desktop');const p=Array.from(c.getContext('2d').getImageData(0,0,1,1).data);
        window.webkit.messageHandlers.windowAction.postMessage(JSON.stringify({action:'sample',pixel:p,width:c.width,height:c.height,displayWidth:c.getBoundingClientRect().width,viewportWidth:innerWidth,viewportHeight:innerHeight,menuHidden:getComputedStyle(document.getElementById('menu-button')).display==='none'}));})()`);
    } else if(message.action==='timeout') {
      console.error('Native crops did not finish smoke test');this.quit();
    }
  }
  observe(crop) {
    if(this.stage==='restored') crop.smokeRestoredWidth=crop.state.width;
    const original=crop.handleMessage.bind(crop);
    crop.handleMessage=text=>{
      const value=JSON.parse(text);
      if(value.action==='sample') {
        try {this.sample(crop,value);}
        catch(error) {console.error('Native crop smoke failed:',error.message);this.quit();}
      }
      else original(text);
    };
  }
  sample(crop,value) {
    if(value.pixel[3]!==255) return;
    const expected=crop.record.bounds.x===0?[224,32,48,255]:[32,64,224,255];
    this.check(JSON.stringify(value.pixel)===JSON.stringify(expected),'Native crop pixels');
    this.check(value.width===400&&value.height===300,'Fixed pixel dimensions');
    this.check(this.network.channels.size===0,'No upstream VNC connection');
    if(this.options.interactive) {
      const dimensions=`${value.viewportWidth}x${value.viewportHeight}`;
      if(this.samples.get(crop.record.id)!==dimensions) {
        this.samples.set(crop.record.id,dimensions);
        console.log('Native crop viewport',crop.record.id,dimensions,'base',crop.aspectBase,'menu',value.menuHidden);
      }
      return;
    }
    if(this.stage==='survivor') {
      this.check(this.crops.windows.size===1,'Closing one crop leaves its sibling');
      this.stage='restored';
      this.crops.disconnect(this.owner);
      this.check(this.crops.windows.size===0&&this.crops.records.length===1,'Reconnect retains the selected crop');
      this.crops.restore(this.owner);
      this.observe([...this.crops.windows.values()][0]);
      return;
    }
    if(this.stage==='restored') {
      if(Math.abs(value.viewportWidth-value.viewportHeight*4/3)>2) return;
      this.check(Math.abs(crop.state.width-crop.smokeRestoredWidth)<=2,'Restored local window size');
      console.log('Native crop smoke passed: two GTK WebViews, exact pixels, local resize, sibling closure, persisted restore and no upstream connections');
      this.quit(); return;
    }
    if(!value.menuHidden || Math.abs(value.viewportWidth - value.viewportHeight * 4/3)>2) return;
    if(!this.samples.has(crop.record.id)) {
      this.check(Math.abs(value.displayWidth-300)<=1,'New crop inherits source scale');
      this.samples.set(crop.record.id,value.displayWidth);
      this.adapter.relayWindows(this).gtk.void.gtk_window_resize(crop.window,600,350);
      return;
    }
    if(value.displayWidth===this.samples.get(crop.record.id)) return;
    this.resized.add(crop.record.id);
    if(this.resized.size===2) {
      this.stage='survivor';
      const first=[...this.crops.windows.values()].find(window=>window.record.bounds.x===0);
      this.crops.close(first.record.id);
    }
  }
}
new CropSmoke().start();
