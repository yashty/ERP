// The barcode reader comes from our own server, never from a CDN. Runs before `dev` and `build`.
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';

copyFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm'), new URL('public/zxing_reader.wasm', import.meta.url));
