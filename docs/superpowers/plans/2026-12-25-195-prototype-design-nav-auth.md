# Prototype Design System, Navigation Shell & Auth/Onboarding Flows — Implementation Plan (Issue #195)

**Spec:** `docs/superpowers/specs/2026-12-25-195-prototype-design-nav-auth-design.md`
**Branch:** `feature/195-prototype-design-nav-auth`

## Tasks

1. **Branch, specs, fonts, brand assets & licensing**
   - Cut `feature/195-prototype-design-nav-auth` from `origin/main` (`03cd37d`).
   - Copy `Droidiga.otf` and `SourceSans.otf` into `android/app/src/main/assets/fonts/` and `ios/ConcordVoice/Fonts/`; copy `logo-symbol.svg` and `logo-full.svg` into `assets/brand/`.
   - Register `UIAppFonts` in `ios/ConcordVoice/Info.plist` (approved protected path) and font resources in `ios/ConcordVoice.xcodeproj/project.pbxproj`.
   - Add `assets/fonts/LICENSES.md` and `## Bundled fonts` in `NOTICE.md`.

2. **4-theme design system, `uiStore`, `profileStore` & UI primitives**
   - `src/ui/theme.ts` (4 WCAG-audited themes, platform-mapped font helpers, backward-compatible `colors`).
   - `src/stores/uiStore.ts` (Zod-validated via `initZod`, memory storage) & `src/stores/profileStore.ts` (wired into `resetAll.ts`).
   - `src/ui/components/{BrandMark,Avatar,ConnectionBanner,SkeletonList,EmptyState}.tsx`.

3. **`ConcordApi`, `session.ts`, SSO validator & capability-gated native bridges**
   - Extend `src/core/ConcordApi.ts` (`CREDENTIAL_ROUTE` + `resendRegistrationCode`, `recoveryBegin`, `recoveryVerify`, `verifyRecoveryMfa`, `recoveryResetAccount`, `getMe`, `listServers`).
   - Add `src/core/ssoCallback.ts`, `src/core/sso.ts`, `src/core/passkey.ts`.
   - Extend `src/state/session.ts` (registration & recovery stages, closure-scoped `pendingRegistrationHandle` & TTL-bounded `pendingPassword`, `releaseKey` on every abort/finally path, static error mapping).

4. **Auth/Onboarding screens, navigation shell, drawer & `You` screen**
   - Upgrade `src/ui/SignIn.tsx` + `src/ui/AuthScreens.tsx` + `App.tsx`.
   - Upgrade `src/ui/Home.tsx` + add `src/ui/{ServersTab,AlertsTab,YouTab,ServerDrawer}.tsx`.

5. **Tests, docs, changelog, reviews, PR & CI**
   - Dispatch `test-writer` for `themeAndUiStores.test.tsx`, `ssoCallback.test.ts`, `authFlows.test.ts`, `navigationShell.test.tsx`.
   - Update `docs/architecture.md`, `docs/threat-model.md`, `CHANGELOG.md`.
   - Dispatch `security-reviewer`, `code-reviewer`, `docs-reviewer`; remediate findings.
   - Verify locally, commit, push, open draft PR, monitor CI & bot reviews, stop at Phase 8 FINAL REVIEW.
