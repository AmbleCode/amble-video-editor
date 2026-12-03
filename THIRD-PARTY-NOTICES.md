# Third-party notices for vendor/

The files in `vendor/` are third-party builds used for optional local auto-captions. They are
distributed unmodified with their notices. Versions, build command and SHA-256 hashes are in
[vendor/PROVENANCE.json](vendor/PROVENANCE.json).

## Eigen (Mozilla Public License 2.0)

`vendor/ort-wasm-simd-threaded.wasm` (ONNX Runtime Web 1.31.1) statically contains
[Eigen](https://eigen.tuxfamily.org/), which is licensed under the Mozilla Public License 2.0.

> This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy
> of the MPL was not distributed with this file, You can obtain one at
> https://mozilla.org/MPL/2.0/.

- Full licence text: [vendor/LICENSE-eigen-MPL-2.0.txt](vendor/LICENSE-eigen-MPL-2.0.txt), also
  reproduced in [vendor/ThirdPartyNotices-onnxruntime.txt](vendor/ThirdPartyNotices-onnxruntime.txt).
- Eigen source code: https://gitlab.com/libeigen/eigen. The revision is the one ONNX Runtime
  1.31.1 selects in its `cmake/deps.txt`.
- Amble has not modified Eigen or the binary. MPL-2.0 applies to Eigen's files only; it does not
  extend to the rest of this repository.

## ONNX Runtime and ONNX Runtime Web (MIT)

- Source code: https://github.com/microsoft/onnxruntime (tag `v1.31.1`). When checked on
  2026-12-02 that address returned 404. Microsoft also offers the source of the third-party
  components in the binary, as described at the top of
  [vendor/ThirdPartyNotices-onnxruntime.txt](vendor/ThirdPartyNotices-onnxruntime.txt).
- Package: https://www.npmjs.com/package/onnxruntime-web/v/1.31.1
- Licence: MIT, text in [vendor/LICENSE-onnxruntime.txt](vendor/LICENSE-onnxruntime.txt).
- The third-party components inside the WebAssembly binary are listed verbatim in
  [vendor/ThirdPartyNotices-onnxruntime.txt](vendor/ThirdPartyNotices-onnxruntime.txt).

## Licences declared only in package metadata

These packages ship no licence file. The licence below is the one declared in each package's
`package.json`.

| Package | Version | Declared licence | Declared author | Source |
| --- | --- | --- | --- | --- |
| onnxruntime-web | 1.31.1 | MIT | fs-eire | https://github.com/microsoft/onnxruntime |
| onnxruntime-common | 1.30.0 | MIT | fs-eire | https://github.com/microsoft/onnxruntime |
| guid-typescript | 1.0.9 | ISC | nicolas | https://github.com/NicolasDeveloper/guid-typescript |

For the two ONNX Runtime packages, the MIT text of the ONNX Runtime project
(`vendor/LICENSE-onnxruntime.txt`, Copyright (c) Microsoft Corporation) applies. For
guid-typescript, the ISC licence terms are:

> Permission to use, copy, modify, and/or distribute this software for any purpose with or
> without fee is hereby granted, provided that the above copyright notice and this permission
> notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
> SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
> AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
> WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
> NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
> OF THIS SOFTWARE.

## Other bundled packages

Transformers.js, @huggingface/jinja, @huggingface/tokenizers, protobufjs, long, flatbuffers and
platform ship licence files, which are kept as `vendor/LICENSE-*.txt`. See [NOTICE](NOTICE).
