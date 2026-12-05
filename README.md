# Speech-to-Text Comparison Prototype

A static web app for comparing speech-to-text engines on the same recordings. It records short clips in the browser, runs them live through the Web Speech API and replays them through Whisper models running locally (WebGPU or WebAssembly), then logs timings, transcripts and device details for export and analysis. All processing happens on the device; there is no backend.

## Requirements

- Node 22 or later
- npm

## Commands

```
npm install      # install dependencies
npm run dev      # development server at http://localhost:5173
npm test         # unit tests
npm run build    # type check and production build into dist/
npm run preview  # serve the production build locally
```

## Deployment (Netlify)

Connect the repository to Netlify. The build command (`npm run build`) and publish directory (`dist`) are read from `netlify.toml`. The same file sets the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers required for cross-origin isolation (multi-threaded WebAssembly).

## Testing on a phone

Microphone access and service workers require HTTPS. Use a Netlify deploy preview, or expose the dev server through a tunnel, for example:

```
cloudflared tunnel --url http://localhost:5173
```

Each origin has its own model cache, so models must be downloaded again for every new origin, including every new tunnel URL.

## Development samples

In development, clips can be added without a microphone. `public/dev-samples/*.wav` is gitignored; generate samples on macOS with `say` and `afconvert`:

```
mkdir -p public/dev-samples
say -o /tmp/sample-1.aiff "The quick brown fox jumps over the lazy dog"
afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/sample-1.aiff public/dev-samples/sample-1.wav
```

Then run in the browser console:

```js
await __sttDebug.addClipFromUrl("/dev-samples/sample-1.wav", "The quick brown fox jumps over the lazy dog");
```

`__sttDebug` also provides `addClip(pcm16k, referenceText)` and `state()`. It is registered only in development and is absent from production builds.

## Browser support

- Chrome and Edge on desktop and Android
- Safari 26 or later on iOS and macOS
- Firefox lacks the Web Speech API; Whisper replay still works where WebAssembly is available

## Known limitations

- Safari below 26 has no WebGPU and is unsupported.
- Sharing the iOS microphone between the recorder and Web Speech is untested.
- Testing on real devices is pending.
- The ONNX Runtime WebAssembly files are self-hosted and are not fetched from a CDN.
