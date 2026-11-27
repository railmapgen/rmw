# Reproducible map pipeline benchmark

Run `npm run benchmark` (or `node --import tsx scripts/benchmark.ts` when the environment disallows the tsx CLI's IPC socket). The script writes `output/benchmark.json` and prints the same JSON. Its geometry and feature IDs are deterministic: 20 × 20 owned z13 tiles, 25 features per tile, totalling 10,000 features. Every tile contains a park, ten cubic roads, ten buildings and four Chinese labels; roads cross tile boundaries.

Measured on 2026-11-16 at 14:07 China Standard Time with Node v26.8.1 on macOS arm64:

| Operation                                                           |      Time |
| ------------------------------------------------------------------- | --------: |
| Build the 10,000-feature RBush index                                |  17.52 ms |
| Query candidates for all 400 tiles                                  |   5.84 ms |
| Generate semantic SVG for all 400 tiles                             |  66.05 ms |
| Freeze source, generate and validate SVG, encode binary, export ZIP | 299.22 ms |
| Read ZIP and validate all metadata, binary, SVG and source          | 113.76 ms |

The average tile query returned 45.90 candidates (maximum 47), rather than scanning 10,000 features. SVG payload total was 2,248,680 bytes; the complete editable `.rmpmap` was 258,523 bytes across nine bundles. Package validation passed for all 400 tiles. Process heap used at the end of the run was 78.65 MiB.

These results measure the CPU-side index, geometry, binary and ZIP pipeline. They do not measure browser image decoding, rasterization, pointer latency, touch behavior or frame rate; those require browser interaction checks on the target device. Timings vary by machine and runtime, so this record is evidence of the measured run rather than a universal performance guarantee.
