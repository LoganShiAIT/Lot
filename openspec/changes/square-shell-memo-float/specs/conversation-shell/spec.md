# Spec Delta

## MODIFIED Requirements

### Requirement: Quiet reading column
The system SHALL present Lot as one sidebar and one reading column. The reading column MUST be centered and MUST NOT exceed about 720 pixels of content width. The sidebar SHALL be light gray and the reading column SHALL be white. Panes, list rows, and controls other than the composer and user message blocks MUST use square corners. Primary actions and the send control MUST NOT use the brand blue `#2f7fe0`.

#### Scenario: Window opens
- **WHEN** the user opens Lot
- **THEN** the window shows a light gray sidebar and one white reading column
- **AND** the reading column is not a row of blue message bubbles under a toolbar
- **AND** the sidebar and the reading column meet on a straight edge

### Requirement: Empty conversation centers the composer
When the main conversation has no messages, the system SHALL show only the composer in the vertical center of the reading column. The composer placeholder SHALL be 「写给 Lot」. The system MUST NOT show a headline, a supporting explanation, or suggestion chips on this surface. When the model key is missing, the system SHALL show a control labeled 「填写 API Key」.

#### Scenario: No messages yet
- **WHEN** the user opens Lot before any conversation message exists
- **THEN** the composer is centered in the reading column
- **AND** the sentences 「想先讨论，还是直接做一件事？」 and 「说「帮我做」，这条对话仍然开着。」 are absent
- **AND** no row of suggested prompts is shown

### Requirement: Memos stay hidden until requested
The system SHALL NOT show a memo column or memo list by default. Memo creation, search, and completion through the conversation tools SHALL keep working. Opening memos SHALL show one square floating sheet over the reading column and MUST NOT change that column's width. The sheet lists each memo with a checkbox. Due notifications SHALL keep their existing behavior.

#### Scenario: Memos exist but were not requested
- **WHEN** unfinished memos exist and the user has not asked to see them or opened the memo control
- **THEN** the conversation surface does not show the memo list
- **AND** the window still has one sidebar and one reading column

#### Scenario: User asks to see memos
- **WHEN** the user asks to see memos
- **THEN** the floating sheet opens over the reading column
- **AND** a banner does not appear at the lower right

#### Scenario: Sidebar control toggles the sheet
- **WHEN** the user activates the sidebar memo control
- **THEN** the floating sheet opens or closes
- **AND** the control shows the count of unfinished memos

#### Scenario: Checklist order
- **WHEN** the sheet is open and both unfinished and completed memos exist
- **THEN** unfinished memos appear before completed memos
- **AND** unfinished memos with a due time appear before unfinished memos without one, earlier due times first
- **AND** a completed memo stays in the list with its text struck through

#### Scenario: Checking completes a memo
- **WHEN** the user checks an unfinished memo
- **THEN** that memo becomes completed

#### Scenario: Clearing a check reopens a memo
- **WHEN** the user clears the checkbox of a completed memo
- **THEN** that memo becomes unfinished

#### Scenario: Sheet is only a checklist
- **WHEN** the sheet is open
- **THEN** it has no search field, no edit control, no delete control, and no control that places the memo into the composer

## ADDED Requirements

### Requirement: Reading column has no live-task strip
The system SHALL NOT show a row of in-progress tasks above the reading column. Unfinished temporary bots SHALL remain on the sidebar. The task surface SHALL remain the list of stored tasks.

#### Scenario: A task is running
- **WHEN** a task is queued or running and the reading column is visible
- **THEN** that task appears on the sidebar
- **AND** the reading column does not show a strip of task capsules

### Requirement: Idle shell does not explain itself
The shell MUST NOT show unsolicited sentences that explain product policy or how to use an empty surface. Short feedback after an action SHALL still be allowed.

#### Scenario: Settings is open
- **WHEN** the user opens settings
- **THEN** the model key field has no paragraph beneath it
- **AND** field labels do not include usage instructions in parentheses

#### Scenario: Task list is empty
- **WHEN** the user opens the task surface and no tasks exist
- **THEN** the surface does not show the sentence 「还没有任务。」
