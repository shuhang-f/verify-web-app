# Add a task

A user types a task and it appears in the list. Tasks survive a reload.

## Sub-features

- `add-button` adds the task with the Add button.
- `add-enter` adds the task with the Enter key.
- `add-persist` keeps tasks after a reload.

## How to get to it

- Type in `New task` and choose `Add`.
- Type in `New task` and press Enter.

## Driving it

- **Before.** `node $v browser screenshot --path add-task/before.png`
- **Button.** `node $v browser fill --label "New task" --value "Buy milk"`, then
  `node $v browser click --role button --name "Add"`. `Buy milk` appears in the list.
- **Enter.** `node $v browser fill --label "New task" --value "Call Sam"`, then
  `node $v browser press --key Enter --label "New task"`. `Call Sam` appears.
- **Persist.** `node $v browser goto /`, then `node $v browser wait --text "Call Sam"`.
- **After.** `node $v browser screenshot --path add-task/after.png`

## Gotchas

- The list updates after the server answers, so wait for the text before a screenshot.
- The demo keeps tasks in memory. Restarting it clears them.
