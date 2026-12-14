# ADR 0007 — Next.js full-stack with route handlers and server components

**Status:** Accepted

## Context

The deliverable needs one runnable product with a serious UI, a typed backend, and testable HTTP endpoints, without maintaining two applications or an API client layer.

## Decision

- Next.js App Router with React Server Components for authenticated reads.
- REST-style `/api/v1` route handlers for all mutations and integration surfaces.
- A shared domain/service layer; no business logic in components.
- Zod validation at the HTTP boundary; services enforce capabilities and invariants.
- Client components only where interaction is required (forms, upload, candidate selection, org switch).
- Custom CSS design system rather than a component library, to keep the visual language deliberate.

## Consequences

- One deployment, one type system, one test harness.
- Server Components bypass HTTP for reads, so read-side API tests use real handlers for the exported API rather than every page query.
- Next.js version-coupled conventions (async `cookies`/`params`, CSP requirement for inline boot scripts) must be respected.
- A separate SPA/mobile client can consume `/api/v1` later; the service layer is the stable core.
