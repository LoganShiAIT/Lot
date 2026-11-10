# Spec Delta

## MODIFIED Requirements

### Requirement: Quiet reading column
The system SHALL present Lot as one sidebar and one reading column. The reading column MUST be centered and MUST NOT exceed about 720 pixels of content width. The window SHALL use one near-white palette and one slate ink for text, marks, and primary actions. Red, amber, and green SHALL appear only for failure, overdue, and completion. Primary actions and the send control MUST NOT use saturated blue, including `#2f7fe0` and `#1f5faf`.

#### Scenario: Window opens
- **WHEN** the user opens Lot
- **THEN** the window shows a sidebar and one reading column on a near-white ground
- **AND** the reading column is not a row of blue message bubbles under a toolbar
- **AND** the send control uses the slate ink rather than a saturated blue

#### Scenario: Adjacent surfaces are open
- **WHEN** the memo rail, phone panel, or task strip is visible in the same window
- **THEN** those surfaces use the same near-white ground and slate ink as the reading column
- **AND** they do not use a near-black ground

### Requirement: Roster shows the primary above dispatched bots
The sidebar SHALL list the primary Lot first, then any temporary or resident bots, with settings at the bottom. The system MUST NOT list past chat sessions and MUST NOT show a search field. The primary row SHALL use the two-loop mark and the word Lot. Each other bot row SHALL use only the single loop and its job name or bot name.

#### Scenario: A temporary bot is working
- **WHEN** a temporary bot exists for an unfinished task
- **THEN** the sidebar shows the primary Lot above that bot
- **AND** the sidebar does not show a list of old conversations

### Requirement: Mark distinguishes the primary from a dispatched bot
The application icon, the window icon, the menu-bar icon, and the primary roster row SHALL use one mark: two overlapping petal loops, without the word Lot. A dispatched or resident bot SHALL use only one of those loops. The system MUST NOT use a rounded-square frame, a pinwheel, a star, or a standalone letter L as the product mark.

#### Scenario: Primary and worker are both visible
- **WHEN** the roster shows the primary and one dispatched bot
- **THEN** the primary shows the two-loop mark
- **AND** the dispatched bot shows only the single loop

#### Scenario: Dock and roster match
- **WHEN** the application icon and the primary roster row are both visible
- **THEN** both show the two-loop mark
- **AND** neither mark contains the word Lot
