/**
 * The codecs of the picture worker: each one's module, its WebAssembly file and the function that takes it.
 * Found by name at run time (pictures.ts), so no import leads the build to them: vite.config.ts hands it the
 * same list, and the built board carries them.
 */
export const CODECS = {
  png: {
    module: '@jsquash/png/decode.js',
    wasm: '@jsquash/png/codec/pkg/squoosh_png_bg.wasm',
    init: 'init',
  },
  jpeg: {
    module: '@jsquash/jpeg/decode.js',
    wasm: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
    init: 'init',
  },
  webp: {
    module: '@jsquash/webp/decode.js',
    wasm: '@jsquash/webp/codec/dec/webp_dec.wasm',
    init: 'init',
  },
  resize: {
    module: '@jsquash/resize/index.js',
    wasm: '@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm',
    init: 'initResize',
  },
  encode: {
    module: '@jsquash/webp/encode.js',
    wasm: '@jsquash/webp/codec/enc/webp_enc_simd.wasm',
    init: 'init',
  },
} as const

/** Every file of the codecs, as `resolve` finds it from where it is asked. */
export const codecFiles = (resolve: (name: string) => string) =>
  Object.values(CODECS).flatMap((c) => [resolve(c.module), resolve(c.wasm)])
