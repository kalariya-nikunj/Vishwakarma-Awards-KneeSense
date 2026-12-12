# Teammate quickstart

## Run marker analysis by itself

Clone KneeSense and enter the module folder:

```sh
git clone https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense.git
cd Vishwakarma-Awards-KneeSense/Round-3/kneesense-markers
npm install
npm run setup
npm run dev
```

Open `http://127.0.0.1:3100` and upload an authorized walking video. The first run needs internet access to install Python packages. Node.js 22.13+ and Python 3.10–3.13 are required.

## Add the feature to the KneeSense app

From the repository's `Round-3` app folder, install the sibling module:

```sh
cd Round-3
npm install ./kneesense-markers
```

Initialize its Python environment once:

```sh
cd kneesense-markers
npm run setup
cd ..
```

In the host Express server:

```js
import { createMarkerRouter } from 'kneesense-markers/server';
app.use('/api/marker-analysis', createMarkerRouter());
```

In the host React page:

```tsx
import { MarkerAnalysis } from 'kneesense-markers';
import 'kneesense-markers/styles.css';

<MarkerAnalysis apiBase="/api/marker-analysis" />
```

See [the full integration guide](docs/INTEGRATION.md) for typed result callbacks, optional wearable data routes, API details and troubleshooting.

## Important model distribution note

The HALPE model file is bundled for the local handoff, but its upstream redistribution terms have not been confirmed. Check [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) before sharing the model through a public or private GitHub repository.
