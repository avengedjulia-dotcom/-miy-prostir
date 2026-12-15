# Local recipe OCR dependencies

- `tesseract.min.js`, worker and notices are from [tesseract.js 5.1.1](https://registry.npmjs.org/tesseract.js/-/tesseract.js-5.1.1.tgz).
- The portable LSTM wrapper with embedded WebAssembly is from [tesseract.js-core 5.1.1](https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-5.1.1.tgz).
- `eng`, `rus` and `ukr` are from [tessdata_fast 4.1.0](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0). They are compressed with deterministic `gzip -n`.
- The upstream Apache-2.0 licenses and bundled third-party notices accompany the assets. `SHA256SUMS` verifies the bytes shipped by this repository.
