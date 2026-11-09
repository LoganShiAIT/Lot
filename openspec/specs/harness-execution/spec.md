# harness-execution Specification

## Purpose
TBD - created by archiving change harness-execution-module. Update Purpose after archive.

## Requirements

### Requirement: Lot remains the only entry
The system SHALL keep the Lot window as the only user interface for conversation, read-only tools, memos, and execution tasks. The system MUST NOT present the DeepSeek Harness page as the application UI.

#### Scenario: User opens the application
- **WHEN** the user opens Lot
- **THEN** the user sees the existing Lot conversation window
- **AND** no harness browser page is loaded as the main view

#### Scenario: Execution is in progress
- **WHEN** a harness-backed task is running
- **THEN** the user continues to use the Lot conversation and the task card inside it

### Requirement: Discussion does not start execution
The system SHALL NOT create a harness session when the user message is constrained to discussion or read-only, including messages that also contain an execution phrase.

#### Scenario: Discuss only
- **WHEN** the user asks to discuss a plan first
- **THEN** the main conversation replies in the chat
- **AND** no harness session and no task card are created

#### Scenario: Discuss constraint wins over an execution phrase
- **WHEN** the user message both asks to discuss first and contains an execution phrase
- **THEN** no harness session is created

### Requirement: Explicit execution creates one Harness session
The system SHALL create one DeepSeek Harness session and one Lot task card when the user gives an explicit execution request that is not constrained to discussion. The system MUST pass the resolved working directory into that session and MUST persist the harness session id on the task.

#### Scenario: Delegate a task
- **WHEN** the user submits an explicit execution request with a working directory
- **THEN** Lot creates one task card bound to one new harness session for that directory
- **AND** the main conversation can accept another message without waiting for the task to finish

#### Scenario: Working directory forms
- **WHEN** the execution request names a Windows drive path, a `~/` path, or a macOS absolute path
- **THEN** the harness session receives the expanded absolute directory
- **AND** a `~/` path is expanded before the session is created

#### Scenario: Same request is not split
- **WHEN** one explicit execution message is accepted
- **THEN** Lot creates exactly one task and one harness session for that message

### Requirement: Progress and terminal state come from the host
The system SHALL update the task card from harness events. A successful RPC acknowledgement MUST NOT by itself mark the task completed. The system MUST record a summary that can be traced to the host result when the host reports completion.

#### Scenario: Task completes
- **WHEN** the harness host reports the session turn completed successfully
- **THEN** the task card shows completed and a summary taken from the host result

#### Scenario: Request accepted is not completion
- **WHEN** the host has only acknowledged the prompt
- **THEN** the task stays in a non-terminal running state

#### Scenario: Host failure
- **WHEN** the host reports the turn failed
- **THEN** the task card shows failed and includes the host error

### Requirement: Append stays on the same task
The system SHALL send an append request to the harness session already stored on that task. The system MUST NOT create a second task or a second session for an append.

#### Scenario: Append while the task exists
- **WHEN** the user submits additional instructions from that task card
- **THEN** Lot sends them to the same harness session id
- **AND** the existing card remains the card for that work

#### Scenario: Append with no session
- **WHEN** the user tries to append to a task that has no harness session id
- **THEN** Lot reports the failure on that card and does not create a replacement task

### Requirement: Stop requests cancellation
The system SHALL send a cancel request for the task's harness session when the user stops that task. The system MUST show the host-confirmed status afterward, and MUST NOT describe the stop as a rollback of files already changed.

#### Scenario: User stops a running task
- **WHEN** the user stops a task that has a harness session
- **THEN** Lot sends cancel to that session
- **AND** the card shows the status confirmed by the host

#### Scenario: Stop is not a rollback
- **WHEN** the host confirms the turn was interrupted
- **THEN** the card shows stopped
- **AND** the card does not claim that existing file changes were reverted

### Requirement: Questions are answerable in Lot
The system SHALL surface a harness question or approval on the same task card, set the task to needs input, and notify the user. A reply submitted on the card MUST be delivered to that same session. The system MUST NOT leave a task blocked on input that the card cannot answer.

#### Scenario: Host asks the user
- **WHEN** the harness session raises a question or approval that includes displayable text
- **THEN** the task becomes needs input, the text is visible on the card, and Lot raises a notification

#### Scenario: User replies
- **WHEN** the user submits a reply on that card
- **THEN** Lot delivers the reply to the same harness session

#### Scenario: Unpresentable interaction
- **WHEN** the host blocks on an interaction Lot cannot display or answer
- **THEN** the task fails with an explanation that the required interaction could not be handled

### Requirement: Authorization stays inside the task directory
The system SHALL treat the session working directory as the write and command boundary for that delegated task. The system MUST refuse the delegation with a visible error when the host cannot confine file changes and commands to that directory.

#### Scenario: Delegation within the task directory
- **WHEN** a task is accepted with a resolved working directory
- **THEN** the harness session is created for that directory under the narrowest available preset that can modify it

#### Scenario: Boundary cannot be enforced
- **WHEN** the lot profile cannot confine the session to the task directory
- **THEN** Lot does not start the session and the task card shows why the delegation was refused

### Requirement: The execution host outlives the window
The system SHALL keep the harness host process running when the user hides or closes the chat window, as long as the Lot application itself is still running. The system MUST stop the host when the application quits. Completion, failure, stop, needs-input, and pending-check states MUST raise a system notification while the application is running.

#### Scenario: Window is closed during a task
- **WHEN** the user closes the chat window while a task is running and the computer stays awake
- **THEN** the harness host keeps running that session

#### Scenario: Application quits
- **WHEN** the user quits Lot
- **THEN** the harness host process is stopped

#### Scenario: Notification opens Lot
- **WHEN** the user activates a Lot notification for a task
- **THEN** the Lot window opens on the existing conversation that contains that task

### Requirement: Disconnects are pending check
The system SHALL mark a running or needs-input harness task as pending check when the host process exits or the session can no longer be confirmed. The system MUST NOT replay the original execution automatically on the next launch.

#### Scenario: Host process exits
- **WHEN** the dsh process exits while a task is running or waiting for input
- **THEN** that task is marked pending check

#### Scenario: Relaunch
- **WHEN** Lot starts again with a pending-check harness task
- **THEN** Lot shows that status and does not submit the original instruction as a new session

### Requirement: Missing host or model is a visible failure
The system SHALL refuse execution with an explicit error when the dsh executable cannot be resolved or the harness model is unavailable. The system MUST NOT fall back to Codex and MUST NOT invent a successful result.

#### Scenario: dsh cannot be found
- **WHEN** the user requests execution and no dsh executable can be resolved
- **THEN** the task card or the conversation shows that the harness host was not found
- **AND** Codex is not started

#### Scenario: Harness model is unavailable
- **WHEN** the host rejects the session prompt because its model is unavailable
- **THEN** the task shows that failure
- **AND** Lot does not copy its own chat API key into the harness credential store

### Requirement: Previous Codex tasks are not replayed
The system SHALL leave historical Codex tasks out of the harness host. A Codex task that was still running when this execution path takes over MUST be marked pending check and MUST NOT be restarted as a harness session.

#### Scenario: Startup finds a running Codex task
- **WHEN** Lot starts and a stored task of kind codex is running
- **THEN** that task is marked pending check
- **AND** no harness session is created from its instruction
