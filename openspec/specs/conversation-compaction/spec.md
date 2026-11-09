# conversation-compaction Specification

## Purpose
TBD - created by archiving change idle-context-compaction. Update Purpose after archive.

## Requirements

### Requirement: Original transcript remains
The system SHALL keep every stored conversation message when it compacts the working context. Compaction MUST NOT delete or rewrite those messages, task records, or memo records. The conversation window SHALL continue to show the stored transcript.

#### Scenario: Compaction finishes
- **WHEN** an idle compaction completes
- **THEN** the stored messages are still present with their original content
- **AND** the conversation window still lists those messages

#### Scenario: Tasks and memos stay in their own records
- **WHEN** compaction runs for a conversation that already has tasks and memos
- **THEN** those task and memo records remain unchanged

### Requirement: Idle time starts compaction
The system SHALL start a compaction only after 30 minutes have passed since the last user message in the main conversation, and only when at least 8 unsummarized user or assistant text messages are waiting. The system MUST NOT reset that idle clock for assistant replies, task progress, or memo notifications. While the main process keeps running, the system SHALL check this on its existing periodic timer. On the next launch, the system SHALL run the same check when the idle gap is already longer than 30 minutes.

#### Scenario: User has been away long enough
- **WHEN** the last user message is at least 30 minutes old and at least 8 unsummarized text messages are waiting
- **THEN** Lot starts one compaction using the configured main-conversation model

#### Scenario: A short exchange is left alone
- **WHEN** the user has been idle for 30 minutes but fewer than 8 unsummarized text messages are waiting
- **THEN** Lot does not call the model for compaction

#### Scenario: The user is still in the conversation
- **WHEN** the last user message is less than 30 minutes old
- **THEN** Lot does not start compaction

#### Scenario: App is opened after a long absence
- **WHEN** Lot starts and the last user message is already more than 30 minutes old with a long enough unsummarized tail
- **THEN** Lot performs the same compaction check without waiting another 30 minutes

### Requirement: One idle period spends one model call
The system SHALL send at most one compaction request in a 30-minute span. That request MUST include the previous summary, when one exists, and MUST include at most the oldest 40 unsummarized text messages. On success the system SHALL replace the working summary and advance the watermark only through the messages included in that request. Messages that arrive after the request input is chosen MUST remain outside that watermark.

#### Scenario: The tail is longer than one call
- **WHEN** more than 40 unsummarized text messages are waiting and compaction succeeds
- **THEN** the watermark moves only through the oldest 40 included messages
- **AND** Lot does not immediately issue another compaction call

#### Scenario: A new message arrives during compaction
- **WHEN** the user sends a message after the compaction input has been selected
- **THEN** that new message is not treated as already summarized

#### Scenario: Continued absence continues later
- **WHEN** another 30 minutes pass with the user still idle and unsummarized messages still remain
- **THEN** Lot may run one more compaction for the next oldest chunk

### Requirement: Working context is the summary plus the new tail
After a summary exists, the system SHALL build the model context from the current summary and the unsummarized user and assistant text after the watermark, together with the long-term memory and the live unfinished-task index defined for those capabilities. The system MUST NOT send the entire stored transcript. While the user is still active, the system SHALL send at most the latest 40 unsummarized text messages in addition to the existing summary.

#### Scenario: User returns after compaction
- **WHEN** the user sends a new message after a summary exists
- **THEN** the model request contains the summary and the messages after the watermark
- **AND** the model request does not contain the full stored transcript

#### Scenario: Active conversation grows past the cap
- **WHEN** the user is still active and more than 40 unsummarized text messages exist
- **THEN** the model request includes the existing summary and only the latest 40 of those messages
- **AND** the older unsummarized messages remain stored for a later idle compaction

### Requirement: Compaction does not keep a copy of tasks
The system SHALL NOT store task instructions, task identifiers, or a task snapshot inside the summary record or the long-term memory records. Unfinished tasks remain available from the task store.

#### Scenario: A task was assigned before the user left
- **WHEN** compaction completes after the user assigned a task
- **THEN** the summary record does not contain that task instruction
- **AND** the task store still has that task

### Requirement: Unfinished tasks are read live
On each main-conversation model turn, the system SHALL include the id, title, and status of unfinished tasks in the model context. Unfinished tasks are those in `queued`, `running`, `needs_input`, or `pending_check`. The system MUST cap how many of those index lines are included and MUST NOT include their instructions in that index. The system SHALL provide a read-only tool that lists tasks and reads one task's stored instruction, status, progress, and result. Completed, failed, and stopped tasks MUST NOT be included in the every-turn index.

#### Scenario: An unfinished task is still open
- **WHEN** the user sends a message while a task is running
- **THEN** the model context includes that task's id, title, and status
- **AND** the model context index does not include that task's instruction

#### Scenario: The model needs the task body
- **WHEN** the model uses the task-reading tool for an id that exists in the task store
- **THEN** the tool returns the stored instruction and current status for that id

#### Scenario: A finished task stays out of the standing index
- **WHEN** the only tasks are completed, failed, or stopped
- **THEN** the every-turn index does not list them

### Requirement: Failed compaction changes nothing
The system SHALL leave the watermark, summary, and memories unchanged when the model is not configured, the compaction call fails, or the response cannot be parsed. The system MUST NOT mark messages summarized in those cases.

#### Scenario: The model call fails
- **WHEN** the compaction request fails
- **THEN** the following model turn still uses the previous summary and watermark

#### Scenario: No model is configured
- **WHEN** the idle interval elapses and the main conversation model is not configured
- **THEN** Lot does not write a summary or any memories
