# ELYORA Intelligent Institute Operating System (EI-OS)
**02T / Teacher Leader · Guided Student · Institute Command**

AI-native multilingual and multicultural virtual institute, with human-led teaching and ELYORA-authoritative learning. This repository is **Institute-only**; it is not a replacement for ELYORA English Mastery.

## Status, 2026-11-07
- **Architecture:** IN DESIGN; proposed supplement, not an approved replacement of earlier instructions.
- **BUILD-23:** historically reported protected baseline; no code copied or modified here.
- **BUILD-24:** Retention & Institute Intelligence foundation planned/in progress per inherited project instructions.
- **This repository:** A0/A1 source audit + architecture registration, and P0 pure-domain kernel **OFFLINE VERIFIED** (23/23 tests, source SHA a12da0c, 2026-11-07). Advisory PQE ran with incomplete coverage; no connected ELYORA integration, backend deployment, or production verification is claimed.
- **02S Guided Student:** source repository still describes branch as PLANNED; documentation of intended interfaces is not approval to release it.

## Read in this order
1. [Project constitution](docs/governance/PROJECT_CONSTITUTION.md)
2. [Architecture and source-of-truth](docs/architecture/REFERENCE_ARCHITECTURE.md)
3. [Engine registry I01–I20](docs/architecture/ENGINE_REGISTRY.md)
4. [Source audit and unresolved evidence](docs/audits/SOURCE_AUDIT_2026-11-07.md)
5. [Build plan and acceptance gates](docs/roadmap/BUILD_PLAN.md)
6. [Agent instructions](AGENTS.md)

## Product zones
- Teacher Leader: teacher-private cabin, authorized student supervision, teaching plans and qualification.
- Guided Student: student-private cabin, teacher-governed learning scope, authorized ELYORA practice.
- Institute Command: multi-tenant governance, organizational operations, intelligence, interventions and business tools.
- Shared virtual rooms: signed media access later; presence is not attendance and learning completion is not mastery.

## Engineer quick start
Node.js 22+; no production secrets or external service required for the initial pure-domain test kernel:
```sh
npm test
node examples/vertical-slice.mjs
```
The example is explicitly **offline simulation** and never calls ELYORA.

## Authoritative sources and reuse
- ELYORA core: https://github.com/hypermindedd/Elyora-EnglishMastery
- Quality engine: https://github.com/hypermindedd/Project-quallity-engine
- [Source audit](docs/audits/SOURCE_AUDIT_2026-11-07.md) separates source evidence from interpretation.

Do not introduce a second Mastery/Learning/Progression engine, grant role/scope from browser input, infer success from documentation, or expose private teacher/student records in management projections.

## Delivery tracking
[Open engineering issues](https://github.com/hypermindedd/ELYORA-Intelligent-Institute-Operating-System/issues) cover A0/A1 approvals, A2/A3 contracts and infrastructure, A4/A5 rooms/ELYORA integration, A6/A7 qualification/intelligence and PQE hard gates. See [initial PQE findings](docs/audits/PQE_FIRST_RUN_2026-11-07.md).

## EI-OS Warm Campus — multilingual preview (v0.3)
The four student/teacher/classroom/command spaces are accessible as a **static OFFLINE PREVIEW**, without simulated authentication or live ELYORA integration. The interface has nine locales: Persian, English, Modern Standard Arabic, Italian, Spanish, Korean, German, French and Russian. The catalog contains eleven provisional target-language programs, including the existing Simplified Chinese and Japanese entries. Interface locale and target language are independent.

```sh
npm run check
npm run web
# open http://127.0.0.1:4173
```

Use the navigation to switch cabin concepts; language selector filters planned language cards; Persian is the default interface language. The locale selector remembers the visitor’s preference when browser storage is available. All live actions explicitly show a not-connected notice. Source illustration assets are first-party SVG prototypes following the four earlier warm reference visuals, not copies of remote search images. See [visual continuity](docs/architecture/VISUAL_REFERENCE_LOCK.md), [eight-language foundation](docs/architecture/EIGHT_LANGUAGE_FOUNDATION.md) and [Work-mode handoff](docs/work/WORK_HANDOFF.md).

**Status:** Offline campus preview implemented and **40/40 unit/contract/HTTP tests + Chromium browser smoke VERIFIED** on the feature branch (run 42387402158). Human design sign-off and Work visual review remain pending; no production login, enrollment, teacher qualification, video, voice, analytics, student data or deployed classroom yet.

Browser screenshot evidence: [GitHub Actions campus preview run](https://github.com/hypermindedd/ELYORA-Intelligent-Institute-Operating-System/actions/runs/42387402158) (artifact: `ei-os-campus-visual-evidence`).

Use `npm run build:campus` to create the static preview in `dist/`. The same output can be served from a nested directory with a trailing slash, such as `/campus/`. The preview contains only public catalog fields.

### Specialty rooms and media lab

Open the student, teacher, classroom or command workspace in the campus preview to discover specialty rooms. Story Studio includes two authored branching text samples. The private workshop keeps its scratchpad only in the current view. The evidence desk is a fictional example.

Run `npm run demo:live` for the separate local WebRTC audio lab. Open its companion link in the same browser, use headphones, and let the companion choose microphone or listen-only mode. The lab uses a temporary local signaling channel with no TURN, recordings, school identity or remote admission. For live product dependencies and future products see [the room architecture](docs/architecture/ROOM_PRODUCTS_FA.md).

### Teacher qualification rehearsal

Run `npm run demo:teacher -- fr-FR` or `npm run demo:teacher -- en-GB` for a moderated text rehearsal with fictional identities. The independent reviewer chooses the learner's follow-up and records task-specific observations. See the [qualification protocol](docs/architecture/TEACHER_LIVE_ASSESSMENT_FA.md) for evidence limits and the scoped live-voice pilot.

The [first directive pilot workspace](apps/pilot/README.md) provides the teacher and student workflow backed by Clerk identity and PostgreSQL scope policy.
