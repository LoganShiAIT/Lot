# dispatch-policy Specification

## Purpose
TBD - created by archiving change lot-shell. Update Purpose after archive.

## Requirements

### Requirement: The primary receives every user message
The system SHALL deliver each user message to the primary Lot conversation. The system MUST NOT open another conversation as the place the user types.

#### Scenario: User sends a message
- **WHEN** the user submits text in the composer
- **THEN** that text is handled in the primary conversation

### Requirement: Collaboration and complexity are both required
Before creating a temporary bot, the system SHALL obtain two judgments from the configured main-conversation model: whether the user explicitly asked for more than one bot to work together, and whether the work is too complex for the primary to finish alone. The system MUST create temporary bots only when both judgments say to dispatch. If either judgment is missing, unclear, or negative, the system SHALL let the primary finish the work in the main conversation and MUST NOT create a harness session for that message.

#### Scenario: Ordinary request
- **WHEN** the user sends a request that does not ask for multi-bot collaboration
- **THEN** the primary handles it in the main conversation
- **AND** no temporary bot is created

#### Scenario: Help phrase without collaboration
- **WHEN** the user message contains an execution phrase such as 「帮我做」 and does not ask several bots to work together
- **THEN** no harness session is created solely because of that phrase

#### Scenario: Collaboration on a simple task
- **WHEN** the user asks for bots to collaborate and the primary judges that it can finish the work alone
- **THEN** the primary finishes the work in the main conversation
- **AND** no temporary bot is created

#### Scenario: Collaboration on a complex task
- **WHEN** the user asks for bots to collaborate and the primary judges that it cannot finish the work alone
- **THEN** Lot creates one or more temporary bots for that work

#### Scenario: Judgment fails
- **WHEN** the model judgment is unavailable or cannot be parsed
- **THEN** the primary handles the message without creating a temporary bot

### Requirement: Temporary bots leave when the job ends
A temporary bot SHALL be a harness task shown on the roster under the primary while its status is `queued`, `running`, `needs_input`, or `pending_check`. The system MUST remove it from the roster when that task becomes `completed`, `failed`, or `stopped`. The task record SHALL remain. The primary SHALL report the outcome in the main conversation. A temporary bot MUST NOT receive a persona memory and MUST NOT receive the primary conversation's long-term memory.

#### Scenario: Work is in progress
- **WHEN** a temporary bot's task is running
- **THEN** the roster lists it under the primary

#### Scenario: Work finishes
- **WHEN** that task completes, fails, or is stopped
- **THEN** the roster no longer lists that temporary bot
- **AND** the task record is still stored

#### Scenario: The user answers the worker
- **WHEN** a temporary bot needs input
- **THEN** the user answers on that task card
- **AND** the composer remains the primary conversation composer

#### Scenario: The user opens the worker
- **WHEN** the user selects a temporary bot in the roster
- **THEN** Lot shows that task's progress
- **AND** Lot does not replace the primary conversation with a separate bot chat

### Requirement: A resident bot is created only by an explicit request
The system SHALL create a resident bot only when the user explicitly asks to create one. A resident bot SHALL remain on the roster and SHALL have a name and its own long-term memory of facts and events. That memory MUST be stored separately from the primary conversation memory and from temporary tasks. The system MUST NOT install `dsh-fish-memory` for this record. Creating a resident bot MUST NOT by itself dispatch additional temporary bots. The system MUST NOT give a resident bot its own composer or hidden chat window.

#### Scenario: User creates a bot
- **WHEN** the user asks to create a new bot
- **THEN** the roster keeps that bot after the request is done
- **AND** the bot has its own memory record

#### Scenario: A simple follow-up names the resident bot
- **WHEN** the user names an existing resident bot but the work is judged simple enough for the primary to finish alone
- **THEN** the primary finishes the work
- **AND** the resident bot is not started

#### Scenario: A complex request names the resident bot
- **WHEN** the user asks that resident bot to take work the primary judges it cannot finish alone
- **THEN** the primary hands that work to the named resident bot

### Requirement: Existing primary tools remain
While the primary handles a message itself, the system SHALL keep the existing read-only file tools, memo tools, task records, tray behavior, and notifications available. This policy MUST NOT delete those capabilities.

#### Scenario: Primary answers without dispatching
- **WHEN** the primary handles a message without a temporary bot
- **THEN** the existing memo and read-only file tools can still be used from that conversation
