# Vendored: Recap Studio scene kit

Source: `RecapStudio-full-E1` (`remotion/kit/`, plus `remotion/src/layout.ts` as `kit/layout.ts`, and `remotion/tools/check_scenes.mjs` as `engine/tools/check_scenes.mjs`).
Kit version 3 (see `CONTRACT.md`). Changes made when vendoring: the two imports of `../src/layout` now read `./layout`. Nothing else.

Status (Phase 0): vendored and type-checked against this engine (`node engine/tools/check_kit.mjs`). NOT yet wired into safe apply or the project template; that happens in Phases 4/5.
The contract check (`tools/check_scenes.mjs`) is the rule enforcer for scene files: see `CONTRACT.md` for the rules.

Also vendored: `kit/SceneStage.tsx` from Recap's `remotion/src/scenes/SceneStage.tsx` (imports re-pointed to `./index` and `./context`). It is the HOST side (not exported from `index.ts`, scenes must not import it): it provides the picture context and the overlay camera for a scene. `npm run test:kit-render` renders all 7 example scenes through it.
