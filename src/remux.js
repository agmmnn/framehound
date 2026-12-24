// Repackages downloaded tracks (MPEG-TS, fragmented MP4, WebM, AAC) into one
// regular MP4. Packets are copied as they are, nothing is re-encoded.
import {
  ALL_FORMATS, BlobSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, Mp4OutputFormat, Output, StreamTarget,
} from '../vendor/mediabunny/mediabunny.min.mjs';

// Not a top-level await: the offscreen page must be listening once it loads.
const ready = navigator.storage.getDirectory().then(async (root) => {
  // Leftovers from an interrupted run.
  for await (const name of root.keys()) await root.removeEntry(name).catch(() => {});
  return root;
});

/**
 * @param videoBlob holds the video, and the audio too unless audioBlob is given;
 *   null for an audio-only file
 * @returns {{ file: File, hasAudio: boolean, dispose: () => Promise<void> }}
 */
export async function toMp4(videoBlob, audioBlob, signal) {
  const root = await ready;
  const inputs = [videoBlob, audioBlob].filter(Boolean).map((b) => new Input({ source: new BlobSource(b), formats: ALL_FORMATS }));
  // Written to private disk storage, so long videos don't have to fit in memory.
  const name = `${crypto.randomUUID()}.mp4`;
  const handle = await root.getFileHandle(name, { create: true });
  const dispose = () => root.removeEntry(name).catch(() => {});
  let output;
  try {
    const video = videoBlob && (await inputs[0].getPrimaryVideoTrack());
    const audio = await inputs.at(-1).getPrimaryAudioTrack();
    if (videoBlob && !video) throw new Error('görüntü izi yok');
    if (!videoBlob && !audio) throw new Error('Bu videoda ses yok.');

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(await handle.createWritable()),
    });
    const tracks = [];
    for (const track of [video, audio].filter(Boolean)) {
      const codec = await track.getCodec();
      if (!codec) throw new Error('bilinmeyen codec');
      const isVideo = track === video;
      const source = isVideo ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
      if (isVideo) output.addVideoTrack(source, { rotation: await track.getRotation() });
      else output.addAudioTrack(source);
      tracks.push({ track, source, first: await track.getFirstTimestamp() });
    }
    // Streams rarely start at zero; shift both tracks by the same amount.
    const offset = Math.min(...tracks.map((t) => t.first));
    await output.start();
    await Promise.all(
      tracks.map(async ({ track, source }) => {
        const meta = { decoderConfig: (await track.getDecoderConfig()) ?? undefined };
        for await (const packet of new EncodedPacketSink(track).packets()) {
          signal?.throwIfAborted();
          await source.add(packet.clone({ timestamp: packet.timestamp - offset }), meta);
        }
        source.close();
      }),
    );
    await output.finalize();
    return { file: await handle.getFile(), hasAudio: !!audio, dispose };
  } catch (err) {
    await output?.cancel().catch(() => {});
    await dispose();
    throw err;
  } finally {
    inputs.forEach((i) => i.dispose());
  }
}
