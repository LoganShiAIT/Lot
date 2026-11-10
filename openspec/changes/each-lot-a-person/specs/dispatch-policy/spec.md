# Spec Delta

## ADDED Requirements

### Requirement: The open Lot receives the message
The system SHALL deliver a user message to the Lot whose conversation is open. The system MUST NOT copy that message into another Lot's conversation.

#### Scenario: User sends a message
- **WHEN** the user submits text in the composer
- **THEN** that text is handled in the open Lot's conversation
- **AND** no other Lot's conversation receives that text

### Requirement: A message does not create a Lot
The system MUST NOT create a Lot because a message asks for help, collaboration, or execution. The system SHALL create a Lot only from the create action, with a name and one paragraph.

#### Scenario: An execution phrase stays in the open Lot
- **WHEN** the user sends a message containing 「帮我做」
- **THEN** no new Lot is created

#### Scenario: User creates a Lot
- **WHEN** the user submits a name and a paragraph through the create action
- **THEN** the system stores a new Lot with that name and that paragraph
- **AND** the new Lot has its own conversation

### Requirement: The background stays on that Lot
The system SHALL keep the creation paragraph as that Lot's background. The paragraph SHALL be either a persona or the background of the work. The system MUST NOT show the paragraph as a roster title, and MUST NOT copy it onto another Lot.

#### Scenario: A persona is given
- **WHEN** the user creates a Lot with a persona paragraph
- **THEN** that Lot keeps the paragraph as its background
- **AND** the roster row shows the Lot's name

#### Scenario: A task background is given
- **WHEN** the user creates a Lot with a paragraph describing the work
- **THEN** that Lot keeps the paragraph as its background
- **AND** the system does not create a visible task from that paragraph

### Requirement: Each Lot keeps the shared tools
While a Lot handles a message itself, the system SHALL keep the existing read-only file tools, memo tools, internal task records, tray behavior, and notifications available. This policy MUST NOT delete those capabilities.

#### Scenario: A Lot answers without execution
- **WHEN** a Lot handles a message without starting a harness session
- **THEN** the existing memo and read-only file tools can still be used from that conversation

## REMOVED Requirements

### Requirement: The primary receives every user message
**Reason**: Each Lot has its own conversation. The open Lot receives what the user types.
**Migration**: Deliver new messages to the selected Lot. Keep messages already stored on the first Lot.

### Requirement: Collaboration and complexity are both required
**Reason**: A new Lot comes from the create action, not from a model judgment about collaboration.
**Migration**: Do not create temporary bots. An execution request stays with the open Lot.

### Requirement: Temporary bots leave when the job ends
**Reason**: The roster no longer shows a harness task as a bot.
**Migration**: Keep the task record. Report the outcome in the Lot that owns the work.

### Requirement: A resident bot is created only by an explicit request
**Reason**: A created Lot is a person with a conversation, not a memory record without a composer.
**Migration**: Give each created Lot a name, a background paragraph, its own messages, and its own memory.

### Requirement: Existing primary tools remain
**Reason**: The tools stay, but they are no longer tied to a single primary conversation.
**Migration**: Use the same tools from whichever Lot is open.
