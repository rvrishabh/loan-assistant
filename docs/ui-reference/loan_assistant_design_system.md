---
name: "Loan Assistant"
description: "Calm, trustworthy modern fintech design system for AI-powered bank loan servicing on clean white and soft gray surfaces."
---

## Overview

Loan Assistant is an AI-powered loan servicing workspace for bank customers. The interface is built to feel trustworthy, calm, and transparent—never flashy or speculative. It pairs crisp white primary surfaces with soft slate-gray secondary containers, hairline borders, and a single deep blue accent for primary actions. Semantic green, amber, and red are reserved strictly for transaction outcomes, risk indicators, and system states. All surfaces are flat with zero gradients.

## Colors

Clean white (`#FFFFFF`) and soft cool gray (`#F8FAFC`, `#F1F5F9`) establish an airy, ledger-like hierarchy. A single deep blue (`#1E40AF`) anchors primary actions and active navigation states, while semantic green, amber, and red communicate payment confirmation, step-up verification or caution, and declined/failed states.

- **Primary:** Deep bank blue (`#1E40AF`) for primary buttons, active navigation indicators, and user chat bubbles.
- **Surfaces:** Pure white (`#FFFFFF`) for elevated cards and the main chat canvas; soft gray (`#F8FAFC` and `#F1F5F9`) for the app shell, left rail, and assistant bubbles.
- **Semantic:** Green (`#15803D`) for verified/success states, Amber (`#B45309`) for warnings, step-up checks, and no-change failures, and Red (`#B91C1C`) for errors and declined actions.

```yaml
colors:
  primary: "#1E40AF"
  on-primary: "#FFFFFF"
  primary-container: "#EFF6FF"
  on-primary-container: "#1E3A8A"
  secondary: "#475569"
  on-secondary: "#FFFFFF"
  secondary-container: "#F1F5F9"
  on-secondary-container: "#1E293B"
  success: "#15803D"
  on-success: "#FFFFFF"
  success-container: "#DCFCE7"
  on-success-container: "#14532D"
  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#78350F"
  error: "#B91C1C"
  on-error: "#FFFFFF"
  error-container: "#FEE2E2"
  on-error-container: "#7F1D1D"
  surface: "#FFFFFF"
  surface-dim: "#F8FAFC"
  surface-container-low: "#F8FAFC"
  surface-container: "#F1F5F9"
  surface-container-high: "#E2E8F0"
  on-surface: "#0F172A"
  on-surface-variant: "#475569"
  outline: "#64748B"
  outline-variant: "#E2E8F0"
```

## Typography

**Inter** is used across all headlines, interface labels, and conversational copy for neutral legibility and crisp tabular numerals (`tabular-nums`) on loan balances, rates, and dates. **Source Code Pro** is used for loan IDs, confirmation numbers, and millisecond latency timings.

```yaml
typography:
  headline-lg:
    fontFamily: "Inter"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.4px
  headline-lg-mobile:
    fontFamily: "Inter"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Inter"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.2px
  headline-sm:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.1px
  body-lg:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  body-md:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  label-md:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Inter"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  mono-md:
    fontFamily: "Source Code Pro"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop screens target a `1440px` workspace composed of three columns: a narrow `220px` left navigation rail, a fluid center chat or workspace column (`max-w-[760px]` centered reading measure), and a fixed `340px` right loan summary panel. Mobile (`390px`) stacks to a full-height chat view with a collapsible loan summary card at the top and a docked composer at the bottom. All spacing follows a strict `4px` / `8px` grid.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Surfaces are flat and separated by subtle `1px` `outline-variant` (`#E2E8F0`) borders and tonal contrast between `#FFFFFF` cards and `#F8FAFC` / `#F1F5F9` backgrounds. No gradients, no glassmorphism, and no heavy drop shadows. Overlays such as the latency drawer use a clean `1px` border and a light, crisp separation shadow.

## Shapes

Cards, modals, and action confirmation panels use a consistent `12px` (`rounded-md`) corner radius. Inputs, buttons, and table containers use `8px` (`rounded-DEFAULT`). Pills, status badges, source chips, and the voice microphone button use `9999px` (`rounded-full`).

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  full: 9999px
```

## Motion & Micro-interaction

Motion is calm, crisp, and purposeful. State transitions on buttons and navigation links resolve in `120ms`; drawers and collapsible panels enter in `220ms` with smooth deceleration. Voice waveforms and typing cursors animate subtly to indicate live system activity without distracting from financial figures.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

Copy is calm, direct, and transparent—written in plain English with sentence case for headings, labels, and buttons. Financial amounts always include two decimal places and `tabular-nums` (e.g., `$500.00`, `$284,120.45`). Loan numbers use `LN-` prefixes (`LN-100231`, `LN-100488`). Error and failed states state clearly whether account balances changed (e.g., `"No changes were made."`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
