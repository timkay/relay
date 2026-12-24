import { videoDecoders, setDecoderRanks } from '../../../../js/nicotine/media/gstreamer-linux.js';

// WebKitGTK's HEVC lookup currently checks the codec name but chooses a
// factory using unconstrained video/x-h265 caps. That can pick a 4:2:0-only
// GPU decoder for Apple's Main 4:4:4 stream, even with prefer-software.
// Exclude only factories whose own caps reject this format, in Relay's child
// WebViews. Installed compatible hardware and software retain their rankings.
export function configureHevcDecoders() {
  const factories = videoDecoders('video/x-h265',
    'video/x-h265, profile=(string)main-444, chroma-format=(string)4:4:4, bit-depth-luma=(uint)8, bit-depth-chroma=(uint)8',
    {minimumRank:64, requireAll:false});
  const exclusions = new Map(factories.filter(item => !item.compatible).map(item => [item.name, 0]));
  if (exclusions.size) {
    const {added} = setDecoderRanks(exclusions, {preserveExisting:true});
    if (added.length) console.log('Relay HEVC: excluding incompatible decoders ' + added.join(', '));
  }
  return factories.some(item => item.compatible);
}
