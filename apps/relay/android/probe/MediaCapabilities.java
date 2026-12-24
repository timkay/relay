package com.thingcontrol.relay.probe;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaFormat;
import android.os.Build;
import android.view.Surface;
import java.nio.ByteBuffer;
import org.json.JSONArray;
import org.json.JSONObject;

/** Codec feasibility only: no recording, screen capture, input or installed app. */
public final class MediaCapabilities {
    private static String hex(ByteBuffer bytes) {
        StringBuilder text = new StringBuilder();
        while (bytes.hasRemaining()) text.append(String.format("%02x", bytes.get() & 255));
        return text.toString();
    }

    private static JSONObject video(MediaCodecInfo info, String mime, int width, int height) throws Exception {
        JSONObject result = new JSONObject();
        result.put("encoder", info.getName());
        result.put("hardware", Build.VERSION.SDK_INT >= 29 && info.isHardwareAccelerated());
        result.put("width", width);
        result.put("height", height);
        MediaCodecInfo.VideoCapabilities limits = info.getCapabilitiesForType(mime).getVideoCapabilities();
        result.put("supportedWidths", limits.getSupportedWidths().toString());
        result.put("supportedHeights", limits.getSupportedHeights().toString());
        result.put("widthAlignment", limits.getWidthAlignment());
        result.put("heightAlignment", limits.getHeightAlignment());
        result.put("supportsSize", limits.isSizeSupported(width, height));
        result.put("supports30Fps", limits.areSizeAndRateSupported(width, height, 30));
        MediaCodec codec = null;
        Surface surface = null;
        try {
            MediaFormat format = MediaFormat.createVideoFormat(mime, width, height);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 8000000);
            format.setInteger(MediaFormat.KEY_FRAME_RATE, 30);
            format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
            if (mime.equals("video/avc")) format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
            format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0);
            codec = MediaCodec.createByCodecName(info.getName());
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            surface = codec.createInputSurface();
            codec.start();
            result.put("surfaceEncoderStarted", true);
        } catch (Exception error) {
            result.put("error", error.toString());
        } finally {
            if (codec != null) codec.release();
            if (surface != null) surface.release();
        }
        return result;
    }

    private static JSONObject audio(String name, int sbrMode) throws Exception {
        JSONObject result = new JSONObject();
        result.put("encoder", name);
        result.put("requestedSbrMode", sbrMode);
        MediaCodec codec = null;
        try {
            MediaFormat format = MediaFormat.createAudioFormat("audio/mp4a-latm", 48000, 2);
            format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectELD);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 64000);
            if (sbrMode >= 0) format.setInteger(MediaFormat.KEY_AAC_SBR_MODE, sbrMode);
            codec = MediaCodec.createByCodecName(name);
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            MediaCodec.BufferInfo buffer = new MediaCodec.BufferInfo();
            boolean inputEnded = false;
            int outputPackets = 0;
            long deadline = System.nanoTime() + 3000000000L;
            while (System.nanoTime() < deadline) {
                if (!inputEnded) {
                    int index = codec.dequeueInputBuffer(10000);
                    if (index >= 0) {
                        // A bounded block of synthetic 48 kHz stereo PCM silence.
                        ByteBuffer input = codec.getInputBuffer(index);
                        int length = Math.min(input.capacity() / 4, 48000) * 4;
                        input.put(new byte[length]);
                        codec.queueInputBuffer(index, 0, length, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                        inputEnded = true;
                    }
                }
                int index = codec.dequeueOutputBuffer(buffer, 10000);
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat actual = codec.getOutputFormat();
                    result.put("outputFormat", actual.toString());
                    ByteBuffer config = actual.getByteBuffer("csd-0");
                    if (config != null) result.put("audioSpecificConfig", hex(config.duplicate()));
                } else if (index >= 0) {
                    if (buffer.size > 0 && (buffer.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) outputPackets++;
                    codec.releaseOutputBuffer(index, false);
                    if ((buffer.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                }
            }
            result.put("encodedPackets", outputPackets);
            result.put("matchesRelayAudioConfig", "f8e65132e000".equals(result.optString("audioSpecificConfig")));
        } catch (Exception error) {
            result.put("error", error.toString());
        } finally {
            if (codec != null) codec.release();
        }
        return result;
    }

    public static void main(String[] args) throws Exception {
        JSONObject report = new JSONObject();
        report.put("model", Build.MODEL);
        report.put("android", Build.VERSION.RELEASE);
        report.put("api", Build.VERSION.SDK_INT);
        report.put("recordedAudio", false);
        report.put("capturedScreen", false);
        JSONArray videos = new JSONArray(), hevc = new JSONArray(), audios = new JSONArray();
        for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (!info.isEncoder() || (Build.VERSION.SDK_INT >= 29 && info.isAlias())) continue;
            for (String type : info.getSupportedTypes()) {
                if (type.equalsIgnoreCase("video/avc") || type.equalsIgnoreCase("video/hevc")) {
                    JSONArray target = type.equalsIgnoreCase("video/avc") ? videos : hevc;
                    for (int[] size : new int[][] {{1920,1080}, {1080,1920}, {1920,1088}, {1920,1200}, {2048,1080}, {2560,1440}, {3840,2160}})
                        target.put(video(info, type, size[0], size[1]));
                }
                if (type.equalsIgnoreCase("audio/mp4a-latm")) {
                    for (int sbrMode : new int[] {-1, 0, 1, 2}) audios.put(audio(info.getName(), sbrMode));
                }
            }
        }
        report.put("h264", videos);
        report.put("hevc", hevc);
        report.put("aacEld", audios);
        System.out.println("RELAY_MEDIA_PROBE=" + report.toString());
    }
}
