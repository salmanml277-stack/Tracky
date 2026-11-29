# Tracky

Tracky is an offline-first expense tracker built with Expo, React Native, TypeScript, Expo Router and SQLite. Transactions remain on this device unless you explicitly export or share a file. There are no bank connections, subscriptions, analytics trackers or automatic uploads.

## What the supplied evidence confirms

- Dark interface with History, Tap and Analytics tabs.
- Three-step Add flow: amount and date, category and optional note, then Cash / Card / Transfer.
- History uses a virtualized transaction list for smoother scrolling through large histories.
- History filters for Today, This Week, This Month and All, grouped by day with totals.
- The eight default categories: Food, Transport, Shopping, Bills, Entertainment, Health, Personal and Other.
- Settings category list and editor, budget amount dialog, and History row edit/delete affordances.

Exact spacing, some colors and category emoji treatment are visual interpretations from screenshots. Credit accounting and analytics behavior were not fully established by the supplied footage. Tracky's Spending screen is an original local summary rather than a claim about the locked original Analytics screen.

## Working Tracky features

- Add, edit, archive, restore and soft-delete transactions; Undo is available after deletion.
- Optional transaction notes appear in History and editing.
- Monthly budget with configurable cycle day, remaining amount, progress, and optional category budgets.
- On-device spending totals by category, current-cycle budget left, and a month-end projection based on the current daily pace.
- Self-contained Spending reports with CSV and print-friendly PDF exports. Choose a custom inclusive date range, include or omit transaction details and private notes, and review category plus cash/card/transfer payment-method totals. PDF tables repeat headers across pages and include page numbers.
- Create, edit, hide and reorder categories.
- Choose display currency/language. Tracky opens on Add; changing currency only changes display and does not convert past amounts.
- Date-range transaction CSV export with optional notes, payment method, type, amount and selected app currency.
- User-initiated JSON backup export and validated restore. The iOS share sheet lets the user choose Files storage (including iCloud Drive, if selected); nothing uploads automatically. Restore asks before replacing local records; device-lock preference is not included in the backup.
- Clear All Data with confirmation, restoring default categories and preferences.
- Optional device biometric lock with the device passcode fallback where the OS supports it.
- Glass-inspired settings and modal surfaces, with subdued color accents and system blur.

The screenshot's Quick Launch rows are present, without the unwanted startup-screen selector. Shortcuts and Siri guidance opens the iPhone Shortcuts app but does not save expenses automatically; users always confirm by tapping Save. Back Tap is an iOS setting you assign manually. A working Lock Screen widget requires a separate WidgetKit extension and native iOS target, so it is explained in Settings but is not implemented. Automatic iCloud backup and paid upgrade prompts are intentionally excluded; backups can be manually saved to iCloud Drive through the iOS share sheet.

## Development and native storage

Native iOS and Android builds use SQLCipher with a random database key stored in SecureStore. On first launch, Tracky copies an existing plaintext `tracky.db` into a separate encrypted database, verifies integrity and row counts, initializes the schema, and only then removes the old database and its SQLite sidecars. If the key is unavailable, Tracky fails closed rather than replacing the encrypted database.

SQLCipher is unavailable in Expo Go and requires a custom native development or release build. An iOS native build requires macOS/Xcode or a configured EAS Build; the iOS JavaScript bundle export alone does not compile or test SQLCipher. Web continues to use its existing SQLite path without SQLCipher. Its SQLite WASM worker requires a secure context plus `Cross-Origin-Embedder-Policy: credentialless` and `Cross-Origin-Opener-Policy: same-origin`; Metro sets these headers in development, and production hosting must set them separately.

Manual JSON backups contain transaction data and notes but are not encrypted; Tracky warns before exporting them. Receipt photos are not included in manual JSON backups.

Install Node.js 22.13+ to run type checks and the SQLite migration test. From PowerShell on Windows:

```powershell
Set-Location "C:\Users\MOHAMED SALMAN ML\Documents\Codex\2026-11-29\referenced-chatgpt-conversation-this-is-an\tracky-expo"
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node --version
npm.cmd --version
npm.cmd install
npx.cmd expo install --check
npm.cmd run typecheck
npm.cmd test
```

Install a custom development build with SQLCipher enabled before starting Metro for device testing. EAS cloud builds can produce iOS binaries from Windows when EAS is configured; local iOS compilation still requires macOS/Xcode. Face ID and SQLCipher migration require on-device/native-build validation. A local-file share works on iOS and Android; local-file sharing is not supported on web by Expo's Sharing API.


## Project files

- `app/` — Expo Router root stack and preserved app entry route.
- `App.tsx` — History, Tap and Spending screens, category charts, plus Settings and export/security flows.
- `src/reports.ts` — on-device CSV summary and self-contained PDF report generation.
- `src/database.ts` — SQLite schema, migrations, default categories, preferences and backup validation.
- `src/secureDatabase.ts` — native SQLCipher key setup and data-preserving migration from the plaintext database.
- `src/domain.ts` — amount conversion, period filters and budget-cycle calculations.
- `src/theme.ts` — light/dark semantic palettes, spacing, typography, radius and motion tokens, plus existing category presentation.
- `tests/domain.test.ts` — domain tests; run with `npm.cmd test` after dependencies are installed.
- `assets/` and `brand/` — Tracky icon assets and editable logo directions.

## Implementation boundaries

Stage 1 foundation: Expo and TypeScript versions are aligned with the installed SDK; strict TypeScript remains enabled; semantic light/dark design tokens are available. Existing screens remain dark-themed until a later UI stage applies the tokens consistently.

Implemented: local budgets, category management, notes, delete undo/archive, CSV, local backup/restore, settings guidance, opt-in biometric lock flow, and SQLCipher configuration plus a guarded plaintext-database migration for native builds.

Not implemented: native widgets, Apple Watch app, native Siri/App Intents, automatic Back Tap binding, separate per-transaction currencies, group cloud sync, or cloud backups. Watch and widget work require native targets. Action Button/Back Tap/Siri integration needs iOS Shortcuts or native App Intents work. No native feature is represented as working merely because a Settings row exists.

Personal names and medical notes from the supplied recording were not copied into the code, screenshots, fixtures or backup examples.
