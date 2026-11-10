# Spec Delta

## ADDED Requirements

### Requirement: The creation paragraph belongs to that Lot
The system SHALL store a Lot's creation paragraph on that Lot, separate from memos, tasks, and other Lots. The system SHALL include that paragraph in model requests for that Lot. The system MUST NOT include it in another Lot's model request.

#### Scenario: A new Lot answers
- **WHEN** the user sends a message to a Lot that was created with a persona or a task background
- **THEN** that Lot's model request includes the creation paragraph
- **AND** another Lot's model request does not include it

#### Scenario: The first Lot has no paragraph
- **WHEN** the Lot named Lot has no creation paragraph
- **THEN** its model request does not invent one

## MODIFIED Requirements

### Requirement: Compaction extracts durable facts and fading events
The system SHALL ask that Lot's model, in the same compaction call that writes the summary, to return long-term facts and separate events. Facts are durable statements of persona, preferences, and agreements. Events are other remembered moments. The system MUST store these on that Lot, distinct from memos, tasks, the transcript, and other Lots' memories. One compaction MUST NOT add more than 8 memory records.

#### Scenario: A preference is stated before the user leaves
- **WHEN** compaction runs for a Lot over a stretch where the user stated a lasting preference
- **THEN** Lot stores that preference as a fact on that Lot
- **AND** it does not store it as a memo

#### Scenario: The write is capped
- **WHEN** the compaction response contains more than 8 candidate memories
- **THEN** Lot stores at most 8 of them on that Lot

### Requirement: Facts stay available on every turn
The system SHALL include up to 2 of that Lot's stored facts in every model request for that Lot, chosen by importance and then recency, whether or not the current user message mentions them. Facts MUST NOT expire. The system MUST NOT inject more than 2 facts on a turn. Stored facts for one Lot MUST be capped at 12, dropping the lowest-importance facts when a new fact would exceed that cap. The system MUST NOT include another Lot's facts.

#### Scenario: The next question is unrelated
- **WHEN** the user sends a message that does not mention a stored fact
- **THEN** that Lot's model request still includes that fact when it is among the two selected facts

#### Scenario: Many facts exist
- **WHEN** that Lot has more than 2 facts stored
- **THEN** the model request includes only 2 of them

### Requirement: Events are recalled by evidence and fade
The system SHALL NOT inject every stored event on every turn. The system SHALL select events locally from the current user message in that Lot, without another model call, and SHALL include at most 6 events and at most 800 characters of event text. A user message with too little evidence MUST recall no events. Event freshness MUST decay with a 30-day half-life used only for ordering. The system MUST NOT delete an event only because it has faded. Fact entries MUST NOT consume the 6 event slots. The system MUST NOT recall another Lot's events.

#### Scenario: The user mentions something that was stored
- **WHEN** the user message contains distinctive evidence for an event stored on that Lot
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

### Requirement: Worker sessions do not receive this memory
The system SHALL NOT inject a Lot's facts, events, or creation paragraph into a harness execution session, and MUST NOT install `dsh-fish-memory` to implement this capability. Memory extraction MUST use the already configured model for that Lot and MUST NOT require a separate API key.

#### Scenario: A task session starts
- **WHEN** Lot creates a harness session for a Lot's execution
- **THEN** that session is not seeded with that Lot's long-term memory

#### Scenario: No second credential
- **WHEN** compaction extracts memories for a Lot
- **THEN** the call uses that Lot's model configuration
