# ScrollForge Design System

Dial: ENERGY 2 / RHYTHM 2 / MOTION 1

## Color Tokens (Lime / Moss / Carbon)

Reference palette stops:
- `#0B0B0B` Carbon Black
- `#1C2A06` Deep Moss
- `#C9F31D` Electric Acid Lime (single deliberate accent)
- `#F6FFD9` Lime Paper Mist

### Dark Mode (Studio Default)
- Canvas Stage: `#0B0B0B`
- Toolbar / Panel Surface: `#141810`
- Elevated Hover Surface: `#1E2418`
- Hairline Divider / Border: `#2E3820`
- Active Tool Fill: `#1C2A06` (text/icon `#C9F31D`)
- Primary Text: `#F6FFD9` (18.96:1 on `#0B0B0B`)
- Secondary Text: `#B9C79E` (10.04:1 on `#141810`)
- Primary CTA (`Capture` / `Recapture`): `#C9F31D` fill, `#0B0B0B` text (15.30:1)

### Light Mode (Daylight Paper)
- Canvas Stage: `#EEF3E2`
- Toolbar / Panel Surface: `#FFFFFF`
- Elevated Hover Surface: `#F7FAF0`
- Hairline Divider / Border: `#C5D0B0`
- Active Tool Fill: `#E8F5B3` (text/icon `#1C2A06` 13.12:1)
- Primary Text: `#0B0B0B` (18.47:1 on `#EEF3E2`)
- Secondary Text: `#3E4A26` (9.49:1 on `#FFFFFF`)
- Primary CTA (`Capture` / `Recapture`): `#C9F31D` fill, `#0B0B0B` text

## Typography
- UI Controls & Labels: `Inter`, `Segoe UI`, 12px regular / 12px semibold for header & primary CTA.
- Technical Readouts (zoom %, dimensions, frame count, seam badges): `JetBrains Mono`, `Cascadia Mono`, `Consolas`, monospace with `tabular-nums`.

## Layout & Concentric Radii
- Compact 52px studio header, 56px segmented floating dock (`12px` group radius / `8px` button radius), 40px contextual options bar, full-bleed stage (`80%+` viewport), and 28px precision status footer.
- Only floating dropdown menus and the capture HUD carry elevation shadow; all dock controls sit flat with crisp `1px` structural borders.
