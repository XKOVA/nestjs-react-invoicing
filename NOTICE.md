# License and Dependency Attribution

This starter uses Apache-2.0, matching the exact license text distributed with public `@xkova/sdk@0.1.0-alpha.19`. See [LICENSE](LICENSE). No private XKOVA implementation is copied here.

Direct dependencies include Apache-2.0 XKOVA SDK, TypeScript and Playwright, and MIT-licensed NestJS/React/Vite/Zod/pg/openid-client/Helmet and associated tooling. Exact transitive versions and declared licenses are recorded in `package-lock.json`. `npm run sbom` generates a CycloneDX inventory. Review transitive notices/licenses before publication; initial attribution is not a completed release review.

The frontend build generates `/THIRD_PARTY_NOTICES.txt` with the pinned React, React DOM, scheduler, Zod, Vite, TourKit React/core and Floating UI DOM/core/utils license texts. TourKit 0.2.0 and its Floating UI dependencies distribute MIT license text retained in that generated browser notice. `npm run licenses` checks lockfile license changes; MPL-2.0 and PSF-2.0 dependencies are present in build/test tooling. Keep upstream notices and review distribution obligations before release.

Sonner is pinned to `2.0.8` (MIT, copyright 2023 Emil Kowalski). Its shipped license is retained in the generated browser notices. The build uses Sonner’s published external stylesheet; the local Vite helper removes only its redundant JavaScript CSS injection so the existing Content Security Policy stays intact.

License metadata and shipped texts passed for all 278 entries in the current lockfile. The generated browser notices carry the licenses for the shipped modules.
