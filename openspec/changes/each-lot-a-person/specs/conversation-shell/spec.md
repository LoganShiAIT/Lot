# Spec Delta

## MODIFIED Requirements

### Requirement: Empty conversation centers the composer
When the open Lot has no messages, the system SHALL show one supporting line and the composer in the vertical center of the reading column. A Lot with no background paragraph SHALL use the question 「想先讨论，还是直接做一件事？」 and the supporting line 「说「帮我做」，这条对话仍然开着。」 A Lot with a background paragraph SHALL show that paragraph as the supporting line and MUST NOT show those two default lines. The system MUST NOT show suggestion chips on this surface.

#### Scenario: No messages yet
- **WHEN** the user opens the Lot named Lot before any message exists and that Lot has no background paragraph
- **THEN** the default question and the composer are centered in the reading column
- **AND** no row of suggested prompts is shown

#### Scenario: A new Lot has a background and no messages
- **WHEN** the user opens a Lot that has a background paragraph and no messages
- **THEN** that paragraph and the composer are centered in the reading column
- **AND** the default question is not shown

### Requirement: Active conversation docks the composer
When the open Lot has messages, the system SHALL place the composer at the bottom of that Lot's reading column. User messages SHALL render as low-contrast rounded blocks. Assistant messages SHALL render as text with the small mark and MUST NOT use a filled chat bubble. The composer SHALL show the configured model name and SHALL show the send control when the field has content. The composer MUST NOT show an attachment control, a voice control, or a model-tier selector.

#### Scenario: A message has been sent
- **WHEN** the open Lot contains at least one message
- **THEN** the composer sits at the bottom of the reading column
- **AND** the assistant reply is shown as text rather than a filled bubble

#### Scenario: Another Lot is opened
- **WHEN** the user selects a different Lot
- **THEN** the reading column shows that Lot's own messages and composer

### Requirement: Memos stay hidden until requested
The system SHALL NOT show a memo panel, roster entry, or banner. Memo creation, search, and completion through the conversation tools SHALL keep working. When the user asks to see memos, the open Lot's reply SHALL include one card for each unfinished memo, showing its text and due time, and SHALL allow marking one complete from that card. Due notifications SHALL keep their existing behavior.

#### Scenario: Memos exist but were not requested
- **WHEN** unfinished memos exist and the user has not asked to see them
- **THEN** the conversation surface does not show the memo list

#### Scenario: User asks to see memos
- **WHEN** the user asks to see memos in the open Lot
- **THEN** that Lot's reply shows a card for each unfinished memo
- **AND** the window does not open a memo panel

## ADDED Requirements

### Requirement: Every Lot uses the product mark
The application icon and every Lot row SHALL use one mark: a rounded-square outline containing a smaller solid rounded square. The system MUST NOT give any Lot a different mark to mean a task or a worker. The system MUST NOT use a pinwheel, a star, or a standalone letter L as the product mark.

#### Scenario: Two Lots are visible
- **WHEN** the roster shows more than one Lot
- **THEN** every Lot row shows the same framed mark as the application icon

### Requirement: Roster lists Lots
The sidebar SHALL list every Lot by name, with settings at the bottom. The first Lot SHALL keep the name Lot. The system MUST NOT list tasks, temporary workers, or past chat sessions as rows, and MUST NOT show a search field.

#### Scenario: A second Lot exists
- **WHEN** the user has created another Lot
- **THEN** the sidebar shows the Lot named Lot and the new Lot as the same kind of row
- **AND** no row is named with a task title

#### Scenario: A long conversation stays one row
- **WHEN** the open Lot has many messages
- **THEN** the sidebar does not add a row for that history

### Requirement: The window hides tasks
The system MUST NOT show a task page, a strip of running tasks, a task card that replaces the reading column, or a second composer for appending to a task.

#### Scenario: Work is underway
- **WHEN** the open Lot has execution in progress
- **THEN** the reading column remains that Lot's conversation
- **AND** the window has no control that opens a task list

### Requirement: Creating a Lot opens its conversation
The window SHALL offer creation from a control placed directly under the Lot rows. That control SHALL open a floating panel over the current interface, where the user enters a name and one paragraph. Opening the panel MUST NOT replace the reading column. After creation the window SHALL close the panel, select that Lot, and show its conversation.

#### Scenario: User creates a Lot
- **WHEN** the user submits a name and a paragraph
- **THEN** the new Lot appears in the roster
- **AND** the reading column shows that Lot's conversation

#### Scenario: The create panel floats
- **WHEN** the user opens creation while a conversation is visible
- **THEN** the name and paragraph fields appear in a panel over that conversation
- **AND** the conversation remains in the reading column

## REMOVED Requirements

### Requirement: Roster shows the primary above dispatched bots
**Reason**: A Lot is a person with one conversation. The roster no longer lists temporary or resident workers under a primary.
**Migration**: Keep the existing main conversation as the Lot named Lot. Do not show task titles as roster rows.

### Requirement: Mark distinguishes the primary from a dispatched bot
**Reason**: Every Lot is the same kind of person, so the window no longer uses a second mark for a worker.
**Migration**: Draw every Lot row with the application mark. When `light-shell-mark` has replaced the rounded square with the two-loop mark, keep that two-loop mark and still use it for every row.

### Requirement: Tasks surface reads the task store
**Reason**: Task records stay in storage, but the window no longer has a task destination.
**Migration**: Show progress, questions, and results as messages in the Lot that owns the work.
