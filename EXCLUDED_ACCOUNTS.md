# Excluded accounts

Every key the team controls. `make bench` never counts a first call signed by one of them, even when the call is otherwise
valid. The parser reads every 64-digit key in backticks on this page.

| Network | Public key | Role |
| --- | --- | --- |
| Esmeralda | `96cb0c9c1438cdcd19927ea6c04d55e9a198293dd5b32575ab9e97901986033a` | campaign operator, published and created the request-card companion |
| Esmeralda | `34877bb424c95d7cac735c01359eaf32de865315e720ed4681428a4b638b9b6b` | deployed the test partner, made the direct call and the self-transfer |
| Esmeralda | `6ee95c53edaf6e168a3bf7ada4ee5c885342dd14b70748cba03e14ab23014715` | test user of the first sponsored call |
| Esmeralda | `3af4f0f016c72d42cdd9884ce4831361667fc9030f21f84f294441e6d9b2994b` | test user of the refused replays |
| Esmeralda | `76483e1c12b0c467904f9c115c873176304e1ebf0c355f9bfa236c5e0a5fc73c` | test user of the call with an appended instruction |
| Esmeralda | `9421778eab61fe4e01ff246e83975bba1299a1b10e15fd3dba4b4c509b49f91f` | test user of the sponsored slot request and of its refused repeat |
