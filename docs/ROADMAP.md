# PrepCBT by Ziglag Institute — Product Enhancement & Development Roadmap

> **Status:** Active Roadmap (Updated with the **PrepCBT Learning Intelligence Engine (LIE)**)  
> **Current Priority:** **Phase 1 — Examination Reliability and Integrity**  
> **Governance:** All 8 original development phases remain intact in their original numbering, order, and scope.

---

## 1. Product Vision & Principles

PrepCBT is evolving from a Computer-Based Testing (CBT) application into an intelligent, reliable, and institution-ready examination management platform serving independent candidates, secondary school students, schools, administrators, and teachers (initially focused on **JAMB UTME**, **WASSCE/WAEC**, and institutional mocks).

1. **Reliability** — Protect candidate answers and ensure dependable examination delivery.
2. **Integrity** — Make examination activities, submissions, and results traceable.
3. **Intelligence** — Turn examination data into useful, transparent learning insights for candidates and institutions.

---

## 2. Official 8-Phase Development Roadmap

| Phase | Title | Release | Core Deliverables (Original + LIE Integration) |
|---|---|---|---|
| **Phase 1** *(Current)* | **Examination Reliability and Integrity** | Release 1 | Attempt lifecycle, reliable manual & auto-submission, answer persistence, session recovery, duplicate submission prevention, consistent status across Candidates/Gradebook/History, network interruption handling. |
| **Phase 2** | **Mobile and Tablet Experience** | Release 1 | Responsive registration, login, student dashboard, exam selection, scheduled mocks, touch-friendly exam interface, responsive question palette, tablet layouts, offline-aware answer recovery. |
| **Phase 3** | **Examination Audit and Security** | Release 2 | Examination event history, submission timestamps, reconnection & refresh records, access records, admin action logs, role/permission review, integrity reporting. |
| **Phase 4** | **Intelligent Question Bank** *(Extended for LIE)* | Release 2 | **Original:** Question-level performance, correct-response %, distractor analysis, difficulty estimation, discrimination analysis, quality indicators, batch comparisons.<br>**LIE Extension:** Subject, topic, **subtopic**, and difficulty classification; topic-level & subtopic-level response analysis; migration & classification strategy for legacy questions. |
| **Phase 5** | **Intelligent Results and Learning Insights** *(Extended for LIE)* | Release 3 | **Original:** Candidate performance reports, subject analysis, history trends, class reports, batch comparisons, score distributions, downloadable reports, release tracking.<br>**LIE Extension:** Post-exam **"My Learning Insights"** tab (separate from official **"Examination Result"**), topic & subtopic breakdown, learning gaps, personalised topic recommendations, suggested practice questions, study priorities, historical learning progress & improvement comparisons. |
| **Phase 6** | **Examination Centre Management** | Release 3 | Examination centre records, centre-specific scheduling, computer & seat allocation, candidate attendance, session monitoring, centre-level reporting. |
| **Phase 7** | **Digital Examination Docket and Verification** | Release 4 | Digital candidate examination docket, QR-based candidate verification, result verification references, institution-authorised verification, verification history. |
| **Phase 8** | **Accessibility, Accommodations & Advanced Learning** *(Extended for LIE)* | Release 4 | **Original:** Configurable accommodations, approved additional time, keyboard accessibility, readability controls, institutional settings.<br>**LIE Extension:** Adaptive recommendations, personalised learning pathways, recommendation refinement from prior performance, learning mastery indicators, integration with educational content & practice resources. |

---

## 3. Learning Intelligence Engine (LIE) — Product & Technical Specification

> **Central Principle:** *"Every examination should help a student understand what they know, identify what they need to improve and discover what they should study next."*

### 3.1 Student Experience Separation
After submission (when results are released under existing release policy), candidates see two distinct sections:
- **A. Examination Result** — Official score, subject breakdown, rank/grade, and released status (never mixed with estimated learning metrics).
- **B. My Learning Insights** — Performance summary, subject/topic/subtopic breakdown, strengths, areas requiring improvement, recommended topics, suggested practice questions, and recommended next learning activities.

### 3.2 Transparent Recommendation Engine Rules
- **Base Metric:** `Performance = (Correct responses / Valid attempted responses) × 100`
- **Safeguards:**
  - Account for insufficient sample sizes, unanswered items, difficulty levels, repeated attempts, and exam-specific topic coverage.
  - Never claim topic mastery from 1–2 questions; surface confidence / sample-size indicators.
  - Classify areas into: *Strong Areas*, *Areas to Maintain*, *Areas Needing Improvement*, *Priority Learning Gaps*, and *Needs More Assessment Data*.
  - Never generate unsupported AI claims; all recommendations must trace directly to recorded examination data.

### 3.3 Focused Practice & Progress Tracking
- Candidates can launch focused practice on a recommended topic using existing classified questions.
- **Practice activities are tracked separately** from official examination attempts and must never auto-create official examination results.
- Subsequent assessments compare performance in previously weak areas (e.g., `30% → 48% → 67% → 81%`) and dynamically adjust recommendations.

---

## 4. Proposed Database & Classification Strategy (For Future Phase 4/5 Approval)

> **Current Schema Audit (`supabase_schema.sql`):**  
> `public.questions` currently stores `subject text not null`, `topic text default 'General'`, and `difficulty text default 'Intermediate'`. It does not yet have a `subtopic` column, nor dedicated analytics/practice tracking tables.

### Proposed Non-Destructive Additions (Not Yet Applied)
1. **Question Classification (`public.questions`)**:
   - Add nullable `subtopic text` column (default `null` or `'General'`).
   - Add optional `classification_status text default 'unclassified'` (`unclassified` | `auto_tagged` | `verified`) so legacy questions without `topic`/`subtopic` can be progressively classified without breaking existing exams.
2. **Question & Topic Performance Aggregates (Phase 4)**:
   - Track per-question attempt counts, correct counts, distractor selection counts, and topic/subtopic rollups.
3. **Practice Sessions Table (`public.practice_sessions`, Phase 5)**:
   - Separate from `public.exam_history` and `public.candidates.exam_result` so focused LIE practice sessions never pollute official exam gradebooks or candidate statuses.

---

## 5. Release Plan & Backlog

- **Release 1 (Phases 1–2):** Examination Reliability & Integrity *(current focus)* + Mobile & Tablet Experience.
- **Release 2 (Phases 3–4):** Examination Audit & Security + Intelligent Question Bank (including LIE Question Classification).
- **Release 3 (Phases 5–6):** Intelligent Results & Learning Insights (LIE Student Portal) + Examination Centre Management.
- **Release 4 (Phases 7–8):** Digital Docket & Verification + Accessibility & Advanced Adaptive Learning (LIE Pathways).
