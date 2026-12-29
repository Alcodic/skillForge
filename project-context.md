# SkillForge Project Context

## 1. Project identity and vision

SkillForge is an AI-powered adaptive learning and knowledge engine. It turns a learner's documents into an interactive learning experience that supports understanding, practice, feedback, reinforcement, application, and mastery tracking.

The problem is that knowing a definition does not necessarily produce understanding, retrieval, retention, or the ability to apply a concept in a new situation. The primary MVP user is a learner with their own study material; the longer-term audience includes students, professionals, and lifelong learners.

The intended learning loop is:

`Learning material -> understand -> ask questions -> practice -> assess -> feedback -> identify weaknesses -> revisit and reinforce -> apply to harder problems -> reassess -> mastery`

## 2. MVP scope

The MVP prioritizes a coherent, deployable learning product over an AI technology showcase. P0 scope includes:

- Landing page, authentication, authorization, and dashboard.
- User-scoped material upload, processing, and reading.
- AI explanations and material-grounded question answering.
- Document extraction, chunking, embeddings, vector search, and RAG.
- Question and quiz generation, MCQ and written-answer practice, evaluation, and feedback.
- Performance, weak-area, progress, and basic reinforcement views.
- Essential testing, documentation, deployment, and security hardening.

P1 items include lightweight points, scores, badges, richer mastery views, stronger application questions, improved streaming, and justified background processing. P2 and V2 work must not displace the P0 learning loop.

Explicitly outside the first-version boundary are Kubernetes-heavy infrastructure, Kafka or Redis without a demonstrated requirement, multi-agent or complex agent frameworks, MCP, model fine-tuning, self-hosted foundation models, premature microservices, and unnecessary distributed infrastructure. Scope is fixed; implementation depth can be reduced to protect the MVP target.

The current repository implements the foundation, authentication, material flows, document processing, reader/tutor capabilities, and AI/RAG building blocks. Quiz, mastery, and some product surfaces remain product scope rather than claims of complete current implementation.

## 3. Technology stack

### Actual frontend

- React 19 with JavaScript and Vite 8.
- React Router 7 for client-side routing.
- TanStack Query for server state and React Query Devtools.
- Tailwind CSS 4, `@base-ui/react`, shadcn utilities, class-variance-authority, and Lucide React.
- ESLint 10 with React hooks and refresh plugins.

The frontend entry point is `frontend/src/main.jsx`; application routes are defined in `frontend/src/App.jsx`. The current frontend package does not include every technology listed as a possible design-stage choice, such as React Hook Form, Zod, or Recharts.

### Actual backend

- Node.js ESM with Express 5.
- Mongoose 9 and the MongoDB driver 7.
- JWT authentication and bcryptjs password hashing.
- Multer upload handling, `pdf-parse` extraction, and dotenv configuration.
- AWS SDK v3 S3 client for original-file storage.
- Qdrant REST client for vector storage and search.
- OpenAI SDK for LLM integration.
- Nodemon for local development.

The backend entry point is `backend/src/app.js`, and the production API is organized as a modular monolith under `backend/src`.

### Data, AI, and external services

- MongoDB is the application database for users, materials, document chunks, conversations, messages, and deletion operations.
- AWS S3 is the selected object store for uploaded originals.
- Qdrant is the vector database; the current configuration uses the `skillforge_chunks_v1` collection, cosine distance, and vector size 1024.
- The current embedding configuration supports the Voyage provider through a provider-independent embedding service boundary. The model, provider, and dimensions are configuration-driven.
- The backend owns LLM and external-service credentials. The browser must never receive provider secrets.
- `compose.yaml` currently provisions Qdrant only; it does not provision MongoDB.

### Testing

- Backend tests use Node's built-in `node:test` and `node:assert/strict`.
- `backend/package.json` exposes `npm test` as `node --test`.
- Existing tests use dependency injection, fakes, schema validation, temporary HTTP servers, and selected real-MongoDB integration files.
- Real MongoDB tests require an externally provided `MONGODB_URI` and protect cleanup by requiring the database name `test`.
- No MongoDB replica-set test environment, `mongodb-memory-server`, Jest, Mocha, or Vitest setup is present in the repository.
- The frontend currently exposes development, build, lint, and preview scripts but no frontend test script.

## 4. Architecture

### Existing approach

SkillForge uses a browser-to-REST-API modular-monolith architecture:

`React frontend -> Express/Node API -> application services -> MongoDB, S3, Qdrant, and AI providers`

The frontend owns presentation, navigation, protected-route behavior, and API interaction. The backend owns authentication, authorization, validation, business logic, persistence, document processing, AI/RAG orchestration, and API responses.

Important backend modules include:

- `routes/`: authentication, dashboard, and material HTTP boundaries.
- `controllers/`: request/response coordination for auth, materials, reader, tutor, and dashboard flows.
- `middleware/`: authentication, upload, file-integrity, upload-error, and idempotency boundaries.
- `models/`: MongoDB schemas for users, materials, chunks, conversations, messages, and deletion operations.
- `services/`: material access and processing, extraction and chunking, embeddings, Qdrant access, retrieval, prompt construction, LLM calls, grounded-response validation, tutor persistence, and deletion orchestration.

### AI/RAG flow

The implemented design is:

1. A user uploads a material through the backend.
2. The original file is stored in S3 and material metadata is stored in MongoDB.
3. Processing extracts text, normalizes it, creates chunks and ownership metadata, generates embeddings, stores vectors in Qdrant, and persists chunk metadata in MongoDB.
4. A learner question is authorized against the user and material.
5. The question is embedded and used for an ownership-filtered Qdrant search.
6. Retrieved vector candidates are checked against owner- and material-scoped MongoDB chunk metadata.
7. A bounded prompt context is built and sent to the LLM.
8. The response is validated for grounding before it is returned to the learning experience.

Retrieval similarity is never an authorization mechanism; ownership must be enforced by the backend and database queries.

### Material lifecycle and deletion

`LearningMaterial` moves through upload and processing states including `UPLOADING`, `QUEUED`, `PROCESSING`, `READY`, and `FAILED`. Processing uses an atomic material claim before work begins.

`MaterialDeletionOperation` is the durable coordination record for cross-store deletion. It contains operation status, per-store cleanup task state, sanitized errors, and worker-lease metadata. The model has a unique operation ID and a unique `{ materialId, userId }` index.

The current deletion orchestration service:

- Validates identifiers and performs owner-scoped duplicate-operation lookup.
- Authorizes the material before starting a new operation.
- Creates the deletion operation and claims the material in one Mongoose transaction.
- Recovers the intended compound-index duplicate-key race.
- Provides owner-scoped status access.
- Allows retry eligibility only for `RETRY_REQUIRED`; actual recovery scheduling remains future work.

The service-level integration boundary is not yet verified against a real MongoDB replica set, and external S3/Qdrant cleanup worker behavior remains outstanding.

## 5. Engineering principles

- Respect the existing architecture, module boundaries, naming, dependency injection, and API conventions.
- Build one complete vertical feature slice at a time: UI, API, business logic, persistence or integration, tests, and release evidence.
- Keep the simplest reliable implementation that solves the product problem. Do not add infrastructure or abstractions for prestige.
- Preserve authentication, owner-scoped authorization, validation, transaction, concurrency, and non-disclosure boundaries.
- Design failure paths alongside success paths.
- AI-generated code must be read, understood, reviewed, tested, and explainable by the engineer accepting it.
- The product owner owns requirements, architecture, business logic, data models, API contracts, debugging, testing, and deployment understanding.

## 6. Current development position

Status below follows **`docs/project-context/SkillForge_Authoritative_Tracker_v31.pdf`**. Older trackers are historical references only.

- Steps 1-6: completed according to the project baseline.
- Step 7: completed with documented exceptions, including the carried-forward reader-pagination exception.
- Step 8: active.
- Step 8.I.1-8.I.7: closed according to Tracker v31.
- Step 8.I.8.1-8.I.8.6: closed.
- Step 8.I.8.6 focused unit tests: 45/45 passing for `node --test tests/materialDeletionOrchestrationService.test.js` from `backend`.
- Exact next checkpoint: **Step 8.I.8.7 - Service-Level Integration Tests**.

The 45/45 result is mocked transaction/session unit-test evidence. It does not prove real MongoDB transaction rollback, replica-set behavior, or concurrent persisted inserts.

### Git baseline at the start of Codex adoption

- Last verified commit: `4e2d6ec836fb0aaf50c3fab30e400fbf7d6d32c2`.
- Two pre-existing modified files contain the completed Step 8.I.8.6 implementation and test changes.
- Focused test evidence: 45/45 passing.
- These changes must be preserved and reviewed before being committed.
- Git status and subsequent commits must be verified, not inferred from previous reports.

This records an important historical boundary: what existed before Codex started modifying our project.

## 7. Outstanding engineering work

The next checkpoint and documented follow-up work include:

- Establish real MongoDB replica-set integration capability.
- Verify transaction rollback for operation-creation and material-claim failures.
- Verify successful atomic operation creation and material claiming against real persistence.
- Verify concurrent duplicate deletion requests and the unique compound index.
- Verify duplicate-key recovery and review the no-matching-operation case, including the documented state re-evaluation question.
- Verify owner-scoped operation access and retry eligibility with persisted records.
- Keep mocked unit tests clearly distinguished from integration tests.
- Complete documented Qdrant verification for filtered deletion, enumeration, pagination, completion semantics, and orphan-vector handling.
- Complete documented S3 verification for deletion, already-absent objects, failure handling, and cross-store cleanup ordering.
- Complete the remaining deletion worker, fencing, lifecycle, and cross-store verification required by the approved design before claiming end-to-end deletion completion.

## 8. Important technical decisions and constraints

- Use Node's built-in `node:test` conventions for backend tests unless an approved architectural decision changes them.
- Preserve the existing dependency-injection patterns used by services and tests.
- Use the existing MongoDB/Mongoose transaction architecture; do not assume standalone MongoDB supports transactions.
- Keep user identity derived from authenticated server-side context at API boundaries.
- Keep external credentials server-side and never print, commit, or expose secret values.
- Treat the current data model, API contracts, owner-scoped queries, and transaction boundaries as approved constraints.
- Do not invent new technologies, APIs, data-model changes, or architectural decisions. Resolve discrepancies against the authoritative documents and actual source code before implementation.

The authoritative tracker is a controlled project record. Codex may propose tracker updates and prepare revised content, but must not overwrite or declare a checkpoint closed without project-owner review and approval.

## Authoritative references

- `docs/project-context/1_SkillForge_Project_Building_Guide.pdf`
- `docs/project-context/2_SkillForge_PRD.pdf`
- `docs/project-context/SkillForge_Authoritative_Tracker_v31.pdf`
- `docs/project-context/SkillForge_Step_4_System_Design_4A_4B_4C.pdf`
- `docs/project-context/SkillForge_Step_4D_Core_Data_Flows.pdf`
- `docs/project-context/SkillForge_Step_4E_Database_Data_Model.pdf`
- `docs/project-context/SkillForge_Step_4F_Detailed_Architecture_and_Scalability.pdf`
- `docs/project-context/SkillForge_Step_5_Technology_Stack_Finalization.pdf`
- Current source code and `backend/package.json` / `frontend/package.json`
