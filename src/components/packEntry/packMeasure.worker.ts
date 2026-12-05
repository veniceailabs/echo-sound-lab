import { deliveryTruePeakDb } from '../../services/dsp/deliveryTruePeak';
import { integratedLoudness } from '../../services/dsp/loudness';
self.onmessage = ({ data }: MessageEvent<{sampleRate:number; channels:Float32Array[]}>) => {
  try {
    if(!data.channels.length || data.channels.length>2 || !data.channels[0].length) throw new Error('Unsupported measurement source');
    const lufs = integratedLoudness(data.channels, data.sampleRate), peak = deliveryTruePeakDb(data.channels, data.sampleRate);
    if(!Number.isFinite(lufs)||!Number.isFinite(peak)) throw new Error('No finite loudness or true-peak measurement');
    self.postMessage({ lufs, peak });
  } catch { self.postMessage({ unavailable:true }); }
};
