# Spec Delta

## Purpose

Gives an execution a project directory and a workspace folder under it, and tells that session it may read the project while keeping new files inside the workspace.

## ADDED Requirements

### Requirement: Project directory comes from a named path
The system SHALL use the absolute path named in an explicit execution request as the project directory. A Windows drive path, a `~/` path, and a macOS absolute path qualify, and `~` MUST be expanded first. This path MUST win over any saved working directory.

#### Scenario: The message names a directory
- **WHEN** the user gives an explicit execution request that names an existing absolute directory
- **THEN** the project directory is that path after `~` expansion

#### Scenario: The message names an existing file
- **WHEN** the named absolute path is an existing file
- **THEN** the project directory is that file's parent directory

#### Scenario: The named path is missing
- **WHEN** the absolute path named in the message does not exist
- **THEN** Lot does not create a harness session
- **AND** the open Lot's conversation says the project directory was not found

### Requirement: Saved directory is used only when the message names none
When an explicit execution request names no absolute path, the system SHALL use the saved harness working directory, then the saved codex working directory. The saved directory MUST already exist. A relative saved directory MUST NOT qualify. The system MUST NOT use the process current directory as the project directory.

#### Scenario: A saved harness directory is used
- **WHEN** the message names no absolute path and a harness working directory is saved
- **THEN** the project directory is that saved directory

#### Scenario: A saved codex directory is the fallback
- **WHEN** the message names no absolute path, no harness working directory is saved, and a codex working directory is saved
- **THEN** the project directory is the saved codex directory

#### Scenario: No directory is available
- **WHEN** the message names no absolute path and neither saved working directory qualifies
- **THEN** Lot does not create a harness session
- **AND** the open Lot's conversation says that a project directory is required

### Requirement: Workspace directory exists before the prompt
Before Lot sends an execution prompt for a project, the system SHALL ensure a directory named `workspace` exists as a direct child of that project directory. The harness session working directory MUST be the project directory. The system MUST NOT add a roster entry, a marker file, or a settings control for the workspace.

#### Scenario: Workspace is missing
- **WHEN** an execution prompt is about to be sent and the project has no `workspace` directory
- **THEN** Lot creates that directory
- **AND** the harness session working directory is the project directory

#### Scenario: Workspace already exists
- **WHEN** `workspace` is already a directory under the project
- **THEN** Lot uses that directory and leaves its existing contents in place

#### Scenario: Workspace cannot be created
- **WHEN** `workspace` exists as a file, or the directory cannot be created
- **THEN** Lot does not send that execution prompt
- **AND** the open Lot's conversation says why

### Requirement: Execution prompts name the workspace
The system SHALL begin every new execution prompt and every appended execution prompt with a statement that gives the absolute project directory, says the project may be read, and says files to be kept are written only in that project's `workspace` directory. The user's text MUST follow the statement. The statement MUST NOT include a Lot's facts, events, or creation paragraph. A reply to a host question or approval MUST remain the answer itself.

#### Scenario: A session starts
- **WHEN** Lot sends the first execution prompt for a project
- **THEN** the prompt states that project path and its `workspace` path before the user's request

#### Scenario: An append names another path
- **WHEN** the user appends an execution request that names a different absolute path
- **THEN** the appended prompt states the original project and its `workspace` path
- **AND** the session working directory stays that project directory

#### Scenario: Memory stays out
- **WHEN** Lot builds an execution prompt for a Lot that has facts and a creation paragraph
- **THEN** those facts and that paragraph are absent from the prompt

#### Scenario: The host asked a question
- **WHEN** the user answers a question or approval from the harness session
- **THEN** the delivered answer is the user's answer
- **AND** the answer does not begin with the workspace statement

### Requirement: Discussion does not create a workspace
The system MUST NOT create a `workspace` directory when the message does not start or continue an execution.

#### Scenario: The user asks to discuss first
- **WHEN** the user asks to discuss a plan first and names an existing project directory
- **THEN** Lot does not create a `workspace` directory for that message
- **AND** no harness session is created
