# long-term-memory Specification

## Purpose
TBD - created by archiving change idle-context-compaction. Update Purpose after archive.

## Requirements

### Requirement: Compaction extracts durable facts and fading events
The system SHALL ask the main-conversation model, in the same compaction call that writes the summary, to return long-term facts and separate events. Facts are durable statements of persona, preferences, and agreements. Events are other remembered moments. The system MUST store these as memory records distinct from memos, tasks, and the transcript. One compaction MUST NOT add more than 8 memory records.

#### Scenario: A preference is stated before the user leaves
- **WHEN** compaction runs over a stretch where the user stated a lasting preference
- **THEN** Lot stores that preference as a fact
- **AND** it does not store it as a memo

#### Scenario: The write is capped
- **WHEN** the compaction response contains more than 8 candidate memories
- **THEN** Lot stores at most 8 of them

### Requirement: Facts stay available on every turn
The system SHALL include up to 2 stored facts in every main-conversation model request, chosen by importance and then recency, whether or not the current user message mentions them. Facts MUST NOT expire. The system MUST NOT inject more than 2 facts on a turn. Stored facts MUST be capped at 12, dropping the lowest-importance facts when a new fact would exceed that cap.

#### Scenario: The next question is unrelated
- **WHEN** the user sends a message that does not mention a stored fact
- **THEN** the model request still includes that fact when it is among the two selected facts

#### Scenario: Many facts exist
- **WHEN** more than 2 facts are stored
- **THEN** the model request includes only 2 of them

### Requirement: Events are recalled by evidence and fade
The system SHALL NOT inject every stored event on every turn. The system SHALL select events locally from the current user message, without another model call, and SHALL include at most 6 events and at most 800 characters of event text. A user message with too little evidence MUST recall no events. Event freshness MUST decay with a 30-day half-life used only for ordering. The system MUST NOT delete an event only because it has faded. Fact entries MUST NOT consume the 6 event slots.

#### Scenario: The user mentions something that was stored
- **WHEN** the user message contains distinctive evidence for a stored event
- **THEN** the model request may include that event
- **AND** Lot does not call the model merely to choose it

#### Scenario: The user message is too thin
- **WHEN** the user message has too little evidence to match events
- **THEN** the model request includes no recalled events
- **AND** selected facts are still included

#### Scenario: An old event is still stored
- **WHEN** an event is older than its half-life
- **THEN** the event remains stored
- **AND** it ranks below a fresher event with equal evidence

### Requirement: Memories are not memos or task instructions
The system SHALL NOT copy memo contents or task instructions into long-term memory during compaction. Creating, completing, and reminding memos SHALL keep their existing behavior.

#### Scenario: A reminder exists
- **WHEN** compaction runs while a memo with a due time exists
- **THEN** that memo remains a memo
- **AND** long-term memory does not gain a copy of that memo content as its storage

#### Scenario: A task instruction exists
- **WHEN** compaction runs after a task was assigned
- **THEN** long-term memory does not store that task instruction

### Requirement: Worker sessions do not receive this memory
The system SHALL NOT inject these facts or events into a harness execution session, and MUST NOT install `dsh-fish-memory` to implement this capability. Memory extraction MUST use the already configured main-conversation model and MUST NOT require a separate API key.

#### Scenario: A task session starts
- **WHEN** Lot creates a harness session for an execution task
- **THEN** that session is not seeded with the main conversation's long-term memory

#### Scenario: No second credential
- **WHEN** compaction extracts memories
- **THEN** the call uses the main conversation model configuration
