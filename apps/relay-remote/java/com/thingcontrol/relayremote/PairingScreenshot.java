package com.thingcontrol.relayremote;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Narrow six-digit Settings-dialog recognition using installed Android fonts.
 * Pixel processing stays beside Bitmap/Paint to avoid millions of JNI copies.
 * This is not general OCR: ambiguous glyphs and competing codes are rejected. */
public final class PairingScreenshot {
    private static final int WIDTH=24, HEIGHT=36;
    private static List<Glyph> templates;
    public static final class Result {
        public final String code;
        public final double confidence;
        Result(String code,double confidence) { this.code=code; this.confidence=confidence; }
    }
    private static final class Box {
        int left,top,right,bottom,count;
        Box(int x,int y) { left=right=x; top=bottom=y; }
        int width() { return right-left+1; }
        int height() { return bottom-top+1; }
    }
    private static final class Glyph {
        final char digit;
        final boolean[] pixels;
        final double aspect;
        Glyph(char digit,boolean[] pixels,double aspect) { this.digit=digit; this.pixels=pixels; this.aspect=aspect; }
    }
    private static boolean ink(int color,boolean light) {
        int value=(Color.red(color)*77+Color.green(color)*150+Color.blue(color)*29)>>8;
        return light ? value>160 : value<120;
    }
    private static boolean[] normalize(int[] pixels,int stride,Box box,boolean light) {
        boolean[] output=new boolean[WIDTH*HEIGHT];
        for (int y=0;y<HEIGHT;y++) for (int x=0;x<WIDTH;x++) {
            int px=box.left+Math.min(box.width()-1,(2*x+1)*box.width()/(2*WIDTH));
            int py=box.top+Math.min(box.height()-1,(2*y+1)*box.height()/(2*HEIGHT));
            output[y*WIDTH+x]=ink(pixels[py*stride+px],light);
        }
        return output;
    }
    private static List<Box> components(int[] pixels,int width,int height,boolean light) {
        boolean[] visited=new boolean[pixels.length];
        int[] queue=new int[pixels.length];
        List<Box> result=new ArrayList<>();
        for (int start=0;start<pixels.length;start++) {
            if (visited[start] || !ink(pixels[start],light)) continue;
            int head=0,tail=1; queue[0]=start; visited[start]=true;
            Box box=new Box(start%width,start/width);
            while (head<tail) {
                int index=queue[head++],x=index%width,y=index/width;
                box.left=Math.min(box.left,x); box.right=Math.max(box.right,x);
                box.top=Math.min(box.top,y); box.bottom=Math.max(box.bottom,y); box.count++;
                for (int dy=-1;dy<=1;dy++) for (int dx=-1;dx<=1;dx++) {
                    if (dx==0 && dy==0 || x+dx<0 || x+dx>=width || y+dy<0 || y+dy>=height) continue;
                    int next=index+dy*width+dx;
                    if (!visited[next] && ink(pixels[next],light)) { visited[next]=true; queue[tail++]=next; }
                }
            }
            if (box.height()>=12 && box.height()<=height/6 && box.width()>=3 &&
                box.width()<=box.height()*1.3 && box.width()>=box.height()*.08 && box.count>=12) result.add(box);
        }
        return result;
    }
    private static synchronized List<Glyph> templates() {
        if (templates!=null) return templates;
        List<Glyph> result=new ArrayList<>();
        String[] fonts={"sans-serif","sans-serif-medium","sans-serif-light","sans-serif-condensed",
            "google-sans","google-sans-text","sans-serif-monospace"};
        for (String font:fonts) for (int style:new int[]{Typeface.NORMAL,Typeface.BOLD}) {
            Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setTypeface(Typeface.create(font,style)); paint.setTextSize(64); paint.setColor(Color.BLACK);
            for (char digit='0';digit<='9';digit++) {
                Bitmap bitmap=Bitmap.createBitmap(100,100,Bitmap.Config.ARGB_8888);
                Canvas canvas=new Canvas(bitmap); canvas.drawColor(Color.WHITE); canvas.drawText(String.valueOf(digit),10,78,paint);
                int[] pixels=new int[10000]; bitmap.getPixels(pixels,0,100,0,0,100,100); bitmap.recycle();
                Box box=null;
                for (int y=0;y<100;y++) for (int x=0;x<100;x++) if (ink(pixels[y*100+x],false)) {
                    if (box==null) box=new Box(x,y);
                    box.left=Math.min(box.left,x); box.right=Math.max(box.right,x);
                    box.top=Math.min(box.top,y); box.bottom=Math.max(box.bottom,y);
                }
                if (box!=null) result.add(new Glyph(digit,normalize(pixels,100,box,false),(double)box.width()/box.height()));
            }
        }
        templates=result; return result;
    }
    private static Result digit(int[] pixels,int width,Box box,boolean light) {
        boolean[] actual=normalize(pixels,width,box,light);
        double[] scores=new double[10];
        for (Glyph template:templates()) {
            int intersection=0,total=0;
            for (int index=0;index<actual.length;index++) {
                if (actual[index]) total++;
                if (template.pixels[index]) total++;
                if (actual[index] && template.pixels[index]) intersection++;
            }
            double aspect=(double)box.width()/box.height();
            double score=2.0*intersection/Math.max(1,total)-Math.min(.2,.08*Math.abs(Math.log(aspect/template.aspect)));
            int value=template.digit-'0'; scores[value]=Math.max(scores[value],score);
        }
        int best=0; for (int index=1;index<10;index++) if (scores[index]>scores[best]) best=index;
        double second=0; for (int index=0;index<10;index++) if (index!=best) second=Math.max(second,scores[index]);
        if (scores[best]<.78 || scores[best]-second<.035) return null;
        return new Result(String.valueOf((char)('0'+best)),scores[best]);
    }
    public static Result recognize(Bitmap bitmap) throws IOException {
        int width=bitmap.getWidth(),height=bitmap.getHeight();
        if (width<100 || height<100 || (long)width*height>4000000) throw new IOException("Unsupported screenshot dimensions");
        int[] pixels=new int[width*height]; bitmap.getPixels(pixels,0,width,0,0,width,height);
        Result best=null; int bestHeight=0;
        for (boolean light:new boolean[]{false,true}) {
            List<Box> boxes=components(pixels,width,height,light);
            boxes.sort(Comparator.comparingInt(box->box.left));
            Map<Box,Result> recognized=new HashMap<>();
            for (Box first:boxes) {
                if (first.height()<bestHeight*.8) continue;
                List<Box> row=new ArrayList<>();
                for (Box box:boxes) if (
                    Math.abs(box.height()-first.height())<=first.height()*.22 &&
                    Math.abs(box.bottom-first.bottom)<=first.height()*.2) row.add(box);
                // A pairing code occupies its own six-glyph line. A numeric
                // IP address/port line must never be mistaken for a code.
                if (row.size()!=6 || row.get(0)!=first) continue;
                StringBuilder code=new StringBuilder(); double confidence=1; Box previous=null;
                for (int index=0;index<6;index++) {
                    Box box=row.get(index);
                    if (previous!=null && (box.left<=previous.right || box.left-previous.right>first.height()*1.5)) break;
                    if (!recognized.containsKey(box)) recognized.put(box,digit(pixels,width,box,light));
                    Result glyph=recognized.get(box); if (glyph==null) break;
                    code.append(glyph.code); confidence=Math.min(confidence,glyph.confidence); previous=box;
                }
                if (code.length()!=6) continue;
                if (best!=null && first.height()>=bestHeight*.8 && first.height()<=bestHeight*1.25 &&
                    !best.code.contentEquals(code)) throw new IOException("Multiple possible pairing codes; enter the code in the notification");
                if (best==null || first.height()>bestHeight) { best=new Result(code.toString(),confidence); bestHeight=first.height(); }
            }
        }
        if (best==null) throw new IOException("Could not confidently read the six-digit pairing code; enter it in the notification");
        return best;
    }
    /** Device-only checks exercise real installed rasterizers, never real codes. */
    public static int selfTest() throws IOException {
        int passed=0;
        for (String font:new String[]{"sans-serif","sans-serif-medium","google-sans","sans-serif-monospace"})
            for (int size:new int[]{28,48,64}) for (boolean dark:new boolean[]{false,true})
                for (String code:new String[]{"163928","045707"}) {
                Bitmap bitmap=Bitmap.createBitmap(700,350,Bitmap.Config.ARGB_8888);
                try {
                    Canvas canvas=new Canvas(bitmap); canvas.drawColor(dark ? Color.rgb(32,32,32) : Color.WHITE);
                    Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG); paint.setTypeface(Typeface.create(font,Typeface.NORMAL));
                    paint.setTextSize(size); paint.setColor(dark ? Color.WHITE : Color.BLACK);
                    canvas.drawText(code,80,160,paint);
                    if (!recognize(bitmap).code.equals(code)) throw new IOException("Screenshot digit self-check failed");
                    passed++;
                } finally { bitmap.recycle(); }
            }
        return passed;
    }
    public static void main(String[] args) throws Exception {
        System.out.println("Screenshot font/scale/theme checks passed: "+selfTest());
        if (args.length==1) {
            Bitmap bitmap=android.graphics.BitmapFactory.decodeFile(args[0]);
            if (bitmap==null) throw new IOException("Could not decode screenshot fixture");
            try { recognize(bitmap); System.out.println("Screenshot fixture recognized confidently"); }
            finally { bitmap.recycle(); }
        }
    }
}
