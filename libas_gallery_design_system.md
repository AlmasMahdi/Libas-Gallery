---
name: "Libas Gallery — Editorial Menswear"
description: "Warm stone, deep charcoal ink, and editorial serif typography for Pakistani unstitched menswear fabrics."
---

## Overview

Libas Gallery is an editorial menswear storefront specializing in Pakistani unstitched suiting—Wash & Wear, Cotton, Winter blends, and Boski-finished cloths sold in full 4 to 4.5-metre cuts. The interface pairs warm stone surfaces (`#F3F1EC`) with deep charcoal ink (`#181715`), olive-khaki accents (`#625F4C`), and generous breathing room so fabric texture, drape, and colour take centre stage.

## Colors

The palette is anchored in raw linen and architectural limestone. Deep charcoal ink handles primary actions and typography, while warm olive-khaki and stone containers organize product shelves and fabric categories without harsh contrast.

```yaml
colors:
  primary: "#181715"
  on-primary: "#FFFFFF"
  primary-container: "#32302E"
  on-primary-container: "#F5F0EC"
  secondary: "#625F4C"
  on-secondary: "#FFFFFF"
  secondary-container: "#E8E3CB"
  on-secondary-container: "#333121"
  background: "#F3F1EC"
  on-background: "#181715"
  surface: "#F3F1EC"
  on-surface: "#181715"
  surface-container-lowest: "#FFFFFF"
  surface-container-low: "#EAE7E0"
  surface-container: "#E2DFD7"
  surface-container-high: "#D9D5CC"
  on-surface-variant: "#494740"
  outline: "#7A776F"
  outline-variant: "#CBC6BD"
  inverse-surface: "#181715"
  inverse-on-surface: "#F4F0EF"
  error: "#BA1A1A"
  on-error: "#FFFFFF"
```

## Typography

**Cormorant Garamond** delivers classic editorial authority for hero statements, section titles, and article headings. **Karla** handles navigation, product metadata, PKR pricing, and body copy with crisp legibility and clean tabular figures.

```yaml
typography:
  display-lg:
    fontFamily: "Cormorant Garamond"
    fontSize: 72px
    fontWeight: 400
    lineHeight: 76px
    letterSpacing: -1.5px
  display-lg-mobile:
    fontFamily: "Cormorant Garamond"
    fontSize: 32px
    fontWeight: 400
    lineHeight: 36px
    letterSpacing: -0.5px
  headline-lg:
    fontFamily: "Cormorant Garamond"
    fontSize: 48px
    fontWeight: 400
    lineHeight: 54px
    letterSpacing: -0.5px
  headline-lg-mobile:
    fontFamily: "Cormorant Garamond"
    fontSize: 28px
    fontWeight: 400
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Cormorant Garamond"
    fontSize: 32px
    fontWeight: 500
    lineHeight: 38px
    letterSpacing: -0.25px
  headline-sm:
    fontFamily: "Cormorant Garamond"
    fontSize: 24px
    fontWeight: 500
    lineHeight: 30px
    letterSpacing: 0px
  title-md:
    fontFamily: "Karla"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Karla"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 26px
    letterSpacing: 0px
  body-md:
    fontFamily: "Karla"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Karla"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 1.5px
  label-md:
    fontFamily: "Karla"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 1.2px
```

## Layout & Spacing

Desktop layouts use a centred max-width container (`1360px` outer, `48px` horizontal padding) with a 12-column CSS Grid for product shelves and 4-column grids for fabric categories. Mobile collapses smoothly to single-column or 2-column product grids with `16px` gutters.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 64px
  page-margin: 48px
```

## Elevation & Depth

Hierarchy relies on tonal surface shifts (`surface` to `surface-container-lowest` or `surface-container-low`) and crisp `1px` `outline-variant` hairlines rather than drop shadows. Product imagery sits flush inside sharp-edged frames.

## Shapes

Architectural, tailored geometry: sharp `0px` corners on primary buttons, product cards, and editorial blocks, with `9999px` reserved strictly for colour swatch dots.

```yaml
rounded:
  none: 0px
  sm: 2px
  DEFAULT: 0px
  md: 4px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are unhurried and restrained, matching the drape of heavy suiting cloth. Image hover zoom and button colour shifts settle cleanly without bounce.

```yaml
motion:
  state-change:
    duration: 200ms
    delay: 0ms
    timingFunction: ease-out
  image-reveal:
    duration: 400ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

- **Tone:** Grounded, proud of Pakistani textile craft, direct and plain-spoken. Speak directly to how the cloth feels, washes, and tailors.
- **Capitalisation:** Sentence case for editorial headlines and descriptions; tracked uppercase for category eyebrows, navigation links, and primary CTA buttons.
- **Terminology:** Always specify yardage (`4–4.5 metres`), fabric type (`Wash & Wear`, `Cotton`, `Winter Stuff`, `Latha`, `Boski-finished`), and `PKR` pricing with comma separators (`PKR 6,999`). Never include fragrances or perfumes.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
