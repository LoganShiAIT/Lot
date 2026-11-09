# conversation-shell Specification

## Purpose
TBD - created by archiving change lot-shell. Update Purpose after archive.

## Requirements

### Requirement: Quiet reading column
The system SHALL present Lot as one sidebar and one reading column. The reading column MUST be centered and MUST NOT exceed about 720 pixels of content width. The interface MUST use a monochrome near-black or near-white palette. Primary actions and the send control MUST NOT use the brand blue `#2f7fe0`.

#### Scenario: Window opens
- **WHEN** the user opens Lot
- **THEN** the window shows a sidebar and one reading column
- **AND** the reading column is not a row of blue message bubbles under a toolbar

### Requirement: Empty conversation centers the composer
When the main conversation has no messages, the system SHALL show one question, one supporting line, and the composer in the vertical center of the reading column. The question SHALL be 「想先讨论，还是直接做一件事？」 and the supporting line SHALL be 「说「帮我做」，这条对话仍然开着。」 The system MUST NOT show suggestion chips on this surface.

#### Scenario: No messages yet
- **WHEN** the user opens Lot before any conversation message exists
- **THEN** the question and the composer are centered in the reading column
- **AND** no row of suggested prompts is shown

### Requirement: Active conversation docks the composer
When the main conversation has messages, the system SHALL place the composer at the bottom of the reading column. User messages SHALL render as low-contrast rounded blocks. Assistant messages SHALL render as text with the small mark and MUST NOT use a filled chat bubble. The composer SHALL show the configured model name and SHALL show the send control when the field has content. The composer MUST NOT show an attachment control, a voice control, or a model-tier selector.

#### Scenario: A message has been sent
- **WHEN** the main conversation contains at least one message
- **THEN** the composer sits at the bottom of the reading column
- **AND** the assistant reply is shown as text rather than a filled bubble

### Requirement: Roster shows the primary above dispatched bots
The sidebar SHALL list the primary Lot first, then any temporary or resident bots, with settings at the bottom. The system MUST NOT list past chat sessions and MUST NOT show a search field. The primary row SHALL use the framed mark and the word Lot. Each other bot row SHALL use only the inner solid mark and its job name or bot name.

#### Scenario: A temporary bot is working
- **WHEN** a temporary bot exists for an unfinished task
- **THEN** the sidebar shows the primary Lot above that bot
- **AND** the sidebar does not show a list of old conversations

### Requirement: Mark distinguishes the primary from a dispatched bot
The application icon and the primary roster row SHALL use one mark: a rounded-square outline containing a smaller solid rounded square. A dispatched or resident bot SHALL use only that inner solid square. The system MUST NOT use a pinwheel, a star, or a standalone letter L as the product mark.

#### Scenario: Primary and worker are both visible
- **WHEN** the roster shows the primary and one dispatched bot
- **THEN** the primary shows the framed mark
- **AND** the dispatched bot shows only the inner solid square

### Requirement: Tasks surface reads the task store
The system SHALL provide a task surface that lists the same task records used by the conversation cards. The system MUST NOT create a second task collection for that surface. Opening an item SHALL show that task's existing progress, append, stop, and reply actions.

#### Scenario: A task exists
- **WHEN** the user opens the task surface
- **THEN** the listed tasks are the tasks stored for the conversation
- **AND** no separate task list is created

### Requirement: Memos stay hidden until requested
The system SHALL NOT show the memo panel in the header by default. Memo creation, search, and completion through the conversation tools SHALL keep working. When the user asks to see memos, the system SHALL show a narrow banner at the lower right of the conversation surface with the count of unfinished memos and the nearest unfinished item. Expanding that banner SHALL allow adding a memo, setting a time, and marking one complete. Due notifications SHALL keep their existing behavior.

#### Scenario: Memos exist but were not requested
- **WHEN** unfinished memos exist and the user has not asked to see them
- **THEN** the conversation surface does not show the memo list

#### Scenario: User asks to see memos
- **WHEN** the user asks to see memos
- **THEN** a banner appears at the lower right with the unfinished count and the nearest unfinished memo
