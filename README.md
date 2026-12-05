# Speech-to-Text Comparison Prototype

A static web app that records speech clips and compares local Whisper models (one at a time) and the Web Speech API on transcript, timing and accuracy.

## Commands

- `npm run dev`: start the development server.
- `npm run build`: type-check and build to `dist`.
- `npm run preview`: serve the built app.
- `npm test`: run unit tests.
- `npm run typecheck`: type-check only.

## Notes

The dev server, preview server and Netlify configuration send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
