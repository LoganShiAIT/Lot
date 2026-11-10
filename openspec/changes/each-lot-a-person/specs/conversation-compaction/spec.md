# Spec Delta

## MODIFIED Requirements

### Requirement: Original transcript remains
The system SHALL keep every stored message of the Lot being compacted. Compaction MUST NOT delete or rewrite those messages, task records, memo records, or any other Lot's messages. That Lot's conversation SHALL continue to show its stored transcript.

#### Scenario: Compaction finishes
- **WHEN** an idle compaction completes for a Lot
- **THEN** that Lot's stored messages are still present with their original content
- **AND** that Lot's conversation still lists those messages

#### Scenario: Another Lot is left alone
- **WHEN** compaction runs for one Lot
- **THEN** every other Lot's messages, summary, and watermark stay as they were

#### Scenario: Tasks and memos stay in their own records
- **WHEN** compaction runs for a Lot that already has tasks and memos
- **THEN** those task and memo records remain unchanged

### Requirement: Idle time starts compaction
The system SHALL start a compaction for a Lot only after 30 minutes have passed since that Lot's last user message, and only when that Lot has at least 8 unsummarized user or assistant text messages waiting. The system MUST NOT reset that Lot's idle clock for assistant replies, execution progress, or memo notifications. While the main process keeps running, the system SHALL check each Lot on its existing periodic timer. On the next launch, the system SHALL run the same check for each Lot whose idle gap is already longer than 30 minutes.

#### Scenario: User has been away long enough
- **WHEN** that Lot's last user message is at least 30 minutes old and at least 8 unsummarized text messages are waiting
- **THEN** Lot starts one compaction for that Lot using its configured model

#### Scenario: A short exchange is left alone
- **WHEN** the user has been idle in a Lot for 30 minutes but fewer than 8 unsummarized text messages are waiting
- **THEN** Lot does not call the model for that Lot

#### Scenario: The user is still in the conversation
- **WHEN** that Lot's last user message is less than 30 minutes old
- **THEN** Lot does not start compaction for that Lot

#### Scenario: App is opened after a long absence
- **WHEN** Lot starts and a Lot's last user message is already more than 30 minutes old with a long enough unsummarized tail
- **THEN** Lot performs that Lot's compaction check without waiting another 30 minutes

### Requirement: One idle period spends one model call
For each Lot, the system SHALL send at most one compaction request in a 30-minute span. That request MUST include that Lot's previous summary, when one exists, and MUST include at most the oldest 40 unsummarized text messages of that Lot. On success the system SHALL replace that Lot's working summary and advance that Lot's watermark only through the messages included in that request. Messages that arrive after the request input is chosen MUST remain outside that watermark. Another Lot MAY be compacted in the same span.

#### Scenario: The tail is longer than one call
- **WHEN** one Lot has more than 40 unsummarized text messages waiting and compaction succeeds
- **THEN** that Lot's watermark moves only through the oldest 40 included messages
- **AND** Lot does not immediately issue another compaction call for that Lot

#### Scenario: A new message arrives during compaction
- **WHEN** the user sends a message to that Lot after the compaction input has been selected
- **THEN** that new message is not treated as already summarized

#### Scenario: Continued absence continues later
- **WHEN** another 30 minutes pass with the user still idle in that Lot and unsummarized messages still remain
- **THEN** Lot may run one more compaction for that Lot's next oldest chunk

### Requirement: Working context is the summary plus the new tail
After a summary exists for a Lot, the system SHALL build that Lot's model context from that Lot's summary and the unsummarized user and assistant text after that Lot's watermark, together with that Lot's long-term memory and that Lot's live unfinished-task index. The system MUST NOT send the entire stored transcript. While the user is still active in that Lot, the system SHALL send at most the latest 40 unsummarized text messages in addition to the existing summary.

#### Scenario: User returns after compaction
- **WHEN** the user sends a new message to a Lot after a summary exists
- **THEN** the model request contains that Lot's summary and the messages after its watermark
- **AND** the model request does not contain that Lot's full stored transcript

#### Scenario: Active conversation grows past the cap
- **WHEN** the user is still active in a Lot and more than 40 unsummarized text messages exist
- **THEN** the model request includes that Lot's summary and only the latest 40 of those messages
- **AND** the older unsummarized messages remain stored for a later idle compaction

### Requirement: Unfinished tasks are read live
On each model turn for a Lot, the system SHALL include the id, title, and status of that Lot's unfinished tasks in the model context. Unfinished tasks are those in `queued`, `running`, `needs_input`, or `pending_check`. The system MUST cap how many of those index lines are included and MUST NOT include their instructions in that index. The system SHALL provide a read-only tool that lists that Lot's tasks and reads one task's stored instruction, status, progress, and result. Completed, failed, and stopped tasks MUST NOT be included in the every-turn index. Another Lot's tasks MUST NOT be included.

#### Scenario: An unfinished task is still open
- **WHEN** the user sends a message to a Lot while its execution is running
- **THEN** the model context includes that task's id, title, and status
- **AND** the model context index does not include that task's instruction

#### Scenario: The model needs the task body
- **WHEN** the model uses the task-reading tool for an id that belongs to that Lot
- **THEN** the tool returns the stored instruction and current status for that id

#### Scenario: A finished task stays out of the standing index
- **WHEN** that Lot's only tasks are completed, failed, or stopped
- **THEN** the every-turn index does not list them

### Requirement: Failed compaction changes nothing
The system SHALL leave that Lot's watermark, summary, and memories unchanged when the model is not configured, the compaction call fails, or the response cannot be parsed. The system MUST NOT mark that Lot's messages summarized in those cases. The system MUST NOT change another Lot.

#### Scenario: The model call fails
- **WHEN** a Lot's compaction request fails
- **THEN** that Lot's following model turn still uses its previous summary and watermark

#### Scenario: No model is configured
- **WHEN** the idle interval elapses for a Lot and that Lot's model is not configured
- **THEN** Lot does not write a summary or any memories for that Lot
