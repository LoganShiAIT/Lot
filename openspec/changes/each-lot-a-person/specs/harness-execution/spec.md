# Spec Delta

## ADDED Requirements

### Requirement: One Lot has one unfinished execution
A Lot MUST NOT have more than one task in `queued`, `running`, or `needs_input`. While such a task exists, a further explicit execution request in that Lot SHALL be sent to that task's harness session. The system MUST NOT create a second task or a second session for it.

#### Scenario: Work is already running
- **WHEN** the user gives another explicit execution request in a Lot that already has a running task
- **THEN** Lot sends the request to that task's harness session
- **AND** the roster and the window still show no task

#### Scenario: The earlier execution is finished
- **WHEN** the user gives an explicit execution request after that Lot's earlier task has completed, failed, or stopped
- **THEN** Lot may create a new internal task and a new harness session

## MODIFIED Requirements

### Requirement: Lot remains the only entry
The system SHALL keep the Lot window as the only user interface for conversation, read-only tools, memos, and execution. The system MUST NOT present the DeepSeek Harness page as the application UI. The system MUST NOT present an internal task as a page, a card, or a roster row.

#### Scenario: User opens the application
- **WHEN** the user opens Lot
- **THEN** the user sees the Lot conversation window
- **AND** no harness browser page is loaded as the main view

#### Scenario: Execution is in progress
- **WHEN** a harness-backed task is running
- **THEN** the user continues in the conversation of the Lot that owns that task
- **AND** the window does not show a task card

### Requirement: Discussion does not start execution
The system SHALL NOT create a harness session when the user message is constrained to discussion or read-only, including messages that also contain an execution phrase.

#### Scenario: Discuss only
- **WHEN** the user asks to discuss a plan first
- **THEN** the open Lot replies in its conversation
- **AND** no harness session and no task card are created

#### Scenario: Discuss constraint wins over an execution phrase
- **WHEN** the user message both asks to discuss first and contains an execution phrase
- **THEN** no harness session is created

### Requirement: Explicit execution creates one Harness session
When the open Lot has no task in `queued`, `running`, or `needs_input`, the system SHALL create one DeepSeek Harness session and one internal task for an explicit execution request that is not constrained to discussion. The system MUST pass the resolved working directory into that session and MUST persist the harness session id on the task. The system MUST NOT create a task card.

#### Scenario: Delegate a task
- **WHEN** the user submits an explicit execution request with a working directory and that Lot has no unfinished execution
- **THEN** Lot creates one internal task bound to one new harness session for that directory
- **AND** that Lot's conversation can accept another message without waiting for the session to finish
- **AND** the window does not show a task card

#### Scenario: Working directory forms
- **WHEN** the execution request names a Windows drive path, a `~/` path, or a macOS absolute path
- **THEN** the harness session receives the expanded absolute directory
- **AND** a `~/` path is expanded before the session is created

#### Scenario: Same request is not split
- **WHEN** one explicit execution message is accepted
- **THEN** Lot creates exactly one task and one harness session for that message

### Requirement: Progress and terminal state come from the host
The system SHALL update the internal task from harness events and SHALL tell the owning Lot's conversation what changed. A successful RPC acknowledgement MUST NOT by itself mark the task completed. The system MUST record a summary that can be traced to the host result when the host reports completion. The system MUST NOT show a task card.

#### Scenario: Task completes
- **WHEN** the harness host reports the session turn completed successfully
- **THEN** the internal task is completed
- **AND** the owning Lot's conversation receives a summary taken from the host result

#### Scenario: Request accepted is not completion
- **WHEN** the host has only acknowledged the prompt
- **THEN** the task stays in a non-terminal running state

#### Scenario: Host failure
- **WHEN** the host reports the turn failed
- **THEN** the internal task is failed
- **AND** the owning Lot's conversation includes the host error

### Requirement: Append stays on the same task
The system SHALL send an append request to the harness session already stored on the Lot's unfinished task. The system MUST NOT create a second task or a second session for an append. The user submits that append from the Lot's composer, not from a task card.

#### Scenario: Append while the task exists
- **WHEN** the user submits additional instructions in a Lot that has an unfinished execution
- **THEN** Lot sends them to the same harness session id
- **AND** no task card is shown

#### Scenario: Append with no session
- **WHEN** the user tries to continue an unfinished execution that has no harness session id
- **THEN** Lot reports the failure in that Lot's conversation and does not create a replacement task

### Requirement: Stop requests cancellation
The system SHALL send a cancel request for the unfinished execution's harness session when the user stops it from that Lot's conversation. The system MUST show the host-confirmed status in that conversation afterward, and MUST NOT describe the stop as a rollback of files already changed.

#### Scenario: User stops a running task
- **WHEN** the user stops the open Lot's running execution
- **THEN** Lot sends cancel to that session
- **AND** the conversation shows the status confirmed by the host

#### Scenario: Stop is not a rollback
- **WHEN** the host confirms the turn was interrupted
- **THEN** the conversation shows that the execution stopped
- **AND** the conversation does not claim that existing file changes were reverted

### Requirement: Questions are answerable in Lot
The system SHALL surface a harness question or approval in the owning Lot's conversation, set the task to needs input, and notify the user. A reply submitted in that conversation MUST be delivered to that same session. The system MUST NOT leave a task blocked on input that the conversation cannot answer. The system MUST NOT require a task card.

#### Scenario: Host asks the user
- **WHEN** the harness session raises a question or approval that includes displayable text
- **THEN** the task becomes needs input, the text is visible in the owning Lot's conversation, and Lot raises a notification

#### Scenario: User replies
- **WHEN** the user submits a reply in that Lot's conversation
- **THEN** Lot delivers the reply to the same harness session

#### Scenario: Unpresentable interaction
- **WHEN** the host blocks on an interaction Lot cannot display or answer
- **THEN** the task fails with an explanation in that Lot's conversation that the required interaction could not be handled

### Requirement: Authorization stays inside the task directory
The system SHALL treat the session working directory as the write and command boundary for that delegated task. The system MUST refuse the delegation with a visible error in the owning Lot's conversation when the host cannot confine file changes and commands to that directory.

#### Scenario: Delegation within the task directory
- **WHEN** a task is accepted with a resolved working directory
- **THEN** the harness session is created for that directory under the narrowest available preset that can modify it

#### Scenario: Boundary cannot be enforced
- **WHEN** the lot profile cannot confine the session to the task directory
- **THEN** Lot does not start the session and the owning Lot's conversation shows why the delegation was refused

### Requirement: The execution host outlives the window
The system SHALL keep the harness host process running when the user hides or closes the chat window, as long as the Lot application itself is still running. The system MUST stop the host when the application quits. Completion, failure, stop, needs-input, and pending-check states MUST raise a system notification while the application is running.

#### Scenario: Window is closed during a task
- **WHEN** the user closes the chat window while an execution is running and the computer stays awake
- **THEN** the harness host keeps running that session

#### Scenario: Application quits
- **WHEN** the user quits Lot
- **THEN** the harness host process is stopped

#### Scenario: Notification opens Lot
- **WHEN** the user activates a Lot notification for an execution
- **THEN** the Lot window opens on the Lot that owns that execution

### Requirement: Disconnects are pending check
The system SHALL mark a running or needs-input harness task as pending check when the host process exits or the session can no longer be confirmed. The system MUST NOT replay the original execution automatically on the next launch. The system SHALL say so in the owning Lot's conversation.

#### Scenario: Host process exits
- **WHEN** the dsh process exits while a task is running or waiting for input
- **THEN** that task is marked pending check

#### Scenario: Relaunch
- **WHEN** Lot starts again with a pending-check harness task
- **THEN** the owning Lot's conversation shows that status
- **AND** Lot does not submit the original instruction as a new session

### Requirement: Missing host or model is a visible failure
The system SHALL refuse execution with an explicit error when the dsh executable cannot be resolved or the harness model is unavailable. The system MUST NOT fall back to Codex and MUST NOT invent a successful result.

#### Scenario: dsh cannot be found
- **WHEN** the user requests execution and no dsh executable can be resolved
- **THEN** the owning Lot's conversation shows that the harness host was not found
- **AND** Codex is not started

#### Scenario: Harness model is unavailable
- **WHEN** the host rejects the session prompt because its model is unavailable
- **THEN** the owning Lot's conversation shows that failure
- **AND** Lot does not copy its own chat API key into the harness credential store
