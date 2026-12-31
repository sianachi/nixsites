// Written by packages/web-pets openui-prompt.test.ts; regenerate with vitest -u.
import type { LibraryJSONSchema } from '@openuidev/lang-core';

export const OPENUI_LIBRARY = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "Stack": {
      "$ref": "#/$defs/Stack"
    },
    "Row": {
      "$ref": "#/$defs/Row"
    },
    "Grid": {
      "$ref": "#/$defs/Grid"
    },
    "Card": {
      "$ref": "#/$defs/Card"
    },
    "Section": {
      "$ref": "#/$defs/Section"
    },
    "Columns": {
      "$ref": "#/$defs/Columns"
    },
    "Spacer": {
      "$ref": "#/$defs/Spacer"
    },
    "Divider": {
      "$ref": "#/$defs/Divider"
    },
    "Heading": {
      "$ref": "#/$defs/Heading"
    },
    "RichText": {
      "$ref": "#/$defs/RichText"
    },
    "Image": {
      "$ref": "#/$defs/Image"
    },
    "Video": {
      "$ref": "#/$defs/Video"
    },
    "Icon": {
      "$ref": "#/$defs/Icon"
    },
    "Quote": {
      "$ref": "#/$defs/Quote"
    },
    "Badge": {
      "$ref": "#/$defs/Badge"
    },
    "Link": {
      "$ref": "#/$defs/Link"
    },
    "Tabs": {
      "$ref": "#/$defs/Tabs"
    },
    "Accordion": {
      "$ref": "#/$defs/Accordion"
    },
    "Text": {
      "$ref": "#/$defs/Text"
    },
    "Stat": {
      "$ref": "#/$defs/Stat"
    },
    "Button": {
      "$ref": "#/$defs/Button"
    },
    "NumberInput": {
      "$ref": "#/$defs/NumberInput"
    },
    "TextInput": {
      "$ref": "#/$defs/TextInput"
    },
    "TextArea": {
      "$ref": "#/$defs/TextArea"
    },
    "Select": {
      "$ref": "#/$defs/Select"
    },
    "Slider": {
      "$ref": "#/$defs/Slider"
    },
    "Toggle": {
      "$ref": "#/$defs/Toggle"
    },
    "Table": {
      "$ref": "#/$defs/Table"
    },
    "Chart": {
      "$ref": "#/$defs/Chart"
    },
    "ItemList": {
      "$ref": "#/$defs/ItemList"
    },
    "Claim": {
      "$ref": "#/$defs/Claim"
    },
    "DecisionTable": {
      "$ref": "#/$defs/DecisionTable"
    },
    "LiveTracker": {
      "$ref": "#/$defs/LiveTracker"
    },
    "Form": {
      "$ref": "#/$defs/Form"
    }
  },
  "required": [
    "Stack",
    "Row",
    "Grid",
    "Card",
    "Section",
    "Columns",
    "Spacer",
    "Divider",
    "Heading",
    "RichText",
    "Image",
    "Video",
    "Icon",
    "Quote",
    "Badge",
    "Link",
    "Tabs",
    "Accordion",
    "Text",
    "Stat",
    "Button",
    "NumberInput",
    "TextInput",
    "TextArea",
    "Select",
    "Slider",
    "Toggle",
    "Table",
    "Chart",
    "ItemList",
    "Claim",
    "DecisionTable",
    "LiveTracker",
    "Form"
  ],
  "additionalProperties": false,
  "$defs": {
    "Stack": {
      "type": "object",
      "properties": {
        "children": {
          "type": "array",
          "items": {}
        },
        "gap": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l"
          ]
        }
      },
      "required": [
        "children"
      ],
      "additionalProperties": false,
      "description": "Vertical layout. The root of every program."
    },
    "Row": {
      "type": "object",
      "properties": {
        "children": {
          "type": "array",
          "items": {}
        },
        "align": {
          "type": "string",
          "enum": [
            "start",
            "center",
            "between"
          ]
        }
      },
      "required": [
        "children"
      ],
      "additionalProperties": false,
      "description": "Horizontal layout that wraps on narrow screens."
    },
    "Grid": {
      "type": "object",
      "properties": {
        "children": {
          "type": "array",
          "items": {}
        },
        "columns": {
          "type": "integer",
          "minimum": 1,
          "maximum": 6
        }
      },
      "required": [
        "children",
        "columns"
      ],
      "additionalProperties": false,
      "description": "Equal-width grid, for keypads, option tiles and stat rows."
    },
    "Card": {
      "type": "object",
      "properties": {
        "title": {
          "type": "string"
        },
        "children": {
          "type": "array",
          "items": {}
        }
      },
      "required": [
        "title",
        "children"
      ],
      "additionalProperties": false,
      "description": "A titled, bordered group."
    },
    "Section": {
      "type": "object",
      "properties": {
        "children": {
          "type": "array",
          "items": {}
        },
        "background": {
          "type": "string",
          "enum": [
            "none",
            "surface",
            "muted",
            "accent"
          ]
        }
      },
      "required": [
        "children"
      ],
      "additionalProperties": false,
      "description": "A padded block that groups children, with an optional background: none, surface, muted or accent (a light tint)."
    },
    "Columns": {
      "type": "object",
      "properties": {
        "children": {
          "type": "array",
          "items": {}
        },
        "split": {
          "type": "string",
          "enum": [
            "equal",
            "left",
            "right"
          ]
        },
        "gap": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l"
          ]
        }
      },
      "required": [
        "children"
      ],
      "additionalProperties": false,
      "description": "Children side by side, stacked on a narrow screen. split: equal, left (first child wider) or right (last child wider)."
    },
    "Spacer": {
      "type": "object",
      "properties": {
        "size": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l"
          ]
        }
      },
      "additionalProperties": false,
      "description": "Empty vertical space: s, m or l."
    },
    "Divider": {
      "type": "object",
      "properties": {
        "spacing": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l"
          ]
        }
      },
      "additionalProperties": false,
      "description": "A thin horizontal rule between parts; spacing is s, m or l around it."
    },
    "Heading": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        },
        "level": {
          "type": "integer",
          "minimum": 1,
          "maximum": 6
        },
        "align": {
          "type": "string",
          "enum": [
            "start",
            "center",
            "end"
          ]
        }
      },
      "required": [
        "text",
        "level"
      ],
      "additionalProperties": false,
      "description": "A heading. level 1 to 6 sets its rank and size; align is start, center or end."
    },
    "RichText": {
      "type": "object",
      "properties": {
        "markdown": {
          "type": "string"
        }
      },
      "required": [
        "markdown"
      ],
      "additionalProperties": false,
      "description": "Formatted text from Markdown (bold, lists, links, tables). No HTML."
    },
    "Image": {
      "type": "object",
      "properties": {
        "file": {
          "type": "string"
        },
        "alt": {
          "type": "string",
          "minLength": 1
        },
        "size": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l",
            "full"
          ]
        }
      },
      "required": [
        "file",
        "alt"
      ],
      "additionalProperties": false,
      "description": "A picture from a file item in this workspace, by its item id (never a URL). alt describes it for people who cannot see it. size: s, m, l or full."
    },
    "Video": {
      "type": "object",
      "properties": {
        "file": {
          "type": "string"
        },
        "label": {
          "type": "string",
          "minLength": 1
        },
        "size": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l",
            "full"
          ]
        }
      },
      "required": [
        "file",
        "label"
      ],
      "additionalProperties": false,
      "description": "A video from a file item in this workspace, by its item id (never a URL). label names it for people who cannot see it. size: s, m, l or full."
    },
    "Icon": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "size": {
          "type": "string",
          "enum": [
            "s",
            "m",
            "l"
          ]
        },
        "label": {
          "type": "string"
        }
      },
      "required": [
        "name"
      ],
      "additionalProperties": false,
      "description": "A small symbol by name: check, x, plus, minus, star, heart, info, alert, calendar, clock, mail, phone, home, user, users, file, folder, link, search, settings, tag, flag, bookmark, bell, lightbulb, target, trophy, chart, book, camera, map-pin, lock, globe, zap, sun, moon, arrow-right, arrow-left, arrow-up, arrow-down. An unknown name shows nothing. label names it when it stands alone; size: s, m or l."
    },
    "Quote": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        },
        "by": {
          "type": "string"
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false,
      "description": "A pulled quotation, with who said it."
    },
    "Badge": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        },
        "tone": {
          "type": "string",
          "enum": [
            "neutral",
            "accent",
            "muted"
          ]
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false,
      "description": "A small label for a state or category. tone: neutral, accent (the current one) or muted."
    },
    "Link": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "to": {
          "type": "string"
        }
      },
      "required": [
        "label",
        "to"
      ],
      "additionalProperties": false,
      "description": "A link with a label. to is the item id of a Nix item in this workspace, or a full https address (opens in a new tab). Nothing else links."
    },
    "Tabs": {
      "type": "object",
      "properties": {
        "labels": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "panels": {
          "type": "array",
          "items": {}
        }
      },
      "required": [
        "labels",
        "panels"
      ],
      "additionalProperties": false,
      "description": "Panels shown one at a time under a row of tabs; labels[i] names panels[i]."
    },
    "Accordion": {
      "type": "object",
      "properties": {
        "titles": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "panels": {
          "type": "array",
          "items": {}
        },
        "open": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "titles",
        "panels"
      ],
      "additionalProperties": false,
      "description": "Panels that open and close under their titles; titles[i] heads panels[i]. open is the index of the one open at first."
    },
    "Text": {
      "type": "object",
      "properties": {
        "value": {
          "type": [
            "string",
            "number"
          ]
        },
        "variant": {
          "type": "string",
          "enum": [
            "display",
            "title",
            "body",
            "note",
            "caption"
          ]
        },
        "tone": {
          "type": "string",
          "enum": [
            "default",
            "muted",
            "accent"
          ]
        }
      },
      "required": [
        "value"
      ],
      "additionalProperties": false,
      "description": "Text or a computed value. display is large, for a calculator screen or a result."
    },
    "Stat": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": [
            "string",
            "number"
          ]
        },
        "unit": {
          "type": "string"
        }
      },
      "required": [
        "label",
        "value"
      ],
      "additionalProperties": false,
      "description": "A labelled figure, such as a result or a total."
    },
    "Button": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "action": {
          "$ref": "#/$defs/ActionExpression"
        },
        "variant": {
          "type": "string",
          "enum": [
            "primary",
            "secondary",
            "ghost"
          ]
        }
      },
      "required": [
        "label",
        "action"
      ],
      "additionalProperties": false,
      "description": "Runs an Action: @Set or @Reset state, @Run a query, or ask the companion."
    },
    "ActionExpression": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "const": "open_url"
            },
            "url": {
              "type": "string"
            }
          },
          "required": [
            "type",
            "url"
          ],
          "additionalProperties": false
        },
        {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "const": "continue_conversation"
            },
            "context": {
              "type": "string"
            }
          },
          "required": [
            "type"
          ],
          "additionalProperties": false
        },
        {
          "type": "object",
          "properties": {
            "type": {
              "type": "string"
            },
            "params": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {}
            }
          },
          "required": [
            "type"
          ],
          "additionalProperties": false
        }
      ]
    },
    "NumberInput": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "number"
        },
        "min": {
          "type": "number"
        },
        "max": {
          "type": "number"
        },
        "step": {
          "type": "number"
        },
        "rules": {
          "type": "object",
          "properties": {
            "required": {
              "type": "boolean"
            },
            "email": {
              "type": "boolean"
            },
            "url": {
              "type": "boolean"
            },
            "numeric": {
              "type": "boolean"
            },
            "min": {
              "type": "number"
            },
            "max": {
              "type": "number"
            },
            "minLength": {
              "type": "number"
            },
            "maxLength": {
              "type": "number"
            },
            "pattern": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "label",
        "value"
      ],
      "additionalProperties": false,
      "description": "A number field bound to a $variable."
    },
    "TextInput": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "string"
        },
        "placeholder": {
          "type": "string"
        },
        "rules": {
          "type": "object",
          "properties": {
            "required": {
              "type": "boolean"
            },
            "email": {
              "type": "boolean"
            },
            "url": {
              "type": "boolean"
            },
            "numeric": {
              "type": "boolean"
            },
            "min": {
              "type": "number"
            },
            "max": {
              "type": "number"
            },
            "minLength": {
              "type": "number"
            },
            "maxLength": {
              "type": "number"
            },
            "pattern": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "label",
        "value"
      ],
      "additionalProperties": false,
      "description": "A text field bound to a $variable."
    },
    "TextArea": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "string"
        },
        "rows": {
          "type": "integer",
          "minimum": 2,
          "maximum": 20
        },
        "rules": {
          "type": "object",
          "properties": {
            "required": {
              "type": "boolean"
            },
            "email": {
              "type": "boolean"
            },
            "url": {
              "type": "boolean"
            },
            "numeric": {
              "type": "boolean"
            },
            "min": {
              "type": "number"
            },
            "max": {
              "type": "number"
            },
            "minLength": {
              "type": "number"
            },
            "maxLength": {
              "type": "number"
            },
            "pattern": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "label",
        "value"
      ],
      "additionalProperties": false,
      "description": "Multi-line text bound to a $variable, for notes and longer answers."
    },
    "Select": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "string"
        },
        "options": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "value": {
                "type": "string"
              },
              "label": {
                "type": "string"
              }
            },
            "required": [
              "value",
              "label"
            ],
            "additionalProperties": false
          }
        },
        "rules": {
          "type": "object",
          "properties": {
            "required": {
              "type": "boolean"
            },
            "email": {
              "type": "boolean"
            },
            "url": {
              "type": "boolean"
            },
            "numeric": {
              "type": "boolean"
            },
            "min": {
              "type": "number"
            },
            "max": {
              "type": "number"
            },
            "minLength": {
              "type": "number"
            },
            "maxLength": {
              "type": "number"
            },
            "pattern": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "label",
        "value",
        "options"
      ],
      "additionalProperties": false,
      "description": "A choice from a list, bound to a $variable holding the chosen value."
    },
    "Slider": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "number"
        },
        "min": {
          "type": "number"
        },
        "max": {
          "type": "number"
        },
        "step": {
          "type": "number"
        }
      },
      "required": [
        "label",
        "value",
        "min",
        "max"
      ],
      "additionalProperties": false,
      "description": "A range slider bound to a $variable."
    },
    "Toggle": {
      "type": "object",
      "properties": {
        "label": {
          "type": "string"
        },
        "value": {
          "type": "boolean"
        },
        "rules": {
          "type": "object",
          "properties": {
            "required": {
              "type": "boolean"
            },
            "email": {
              "type": "boolean"
            },
            "url": {
              "type": "boolean"
            },
            "numeric": {
              "type": "boolean"
            },
            "min": {
              "type": "number"
            },
            "max": {
              "type": "number"
            },
            "minLength": {
              "type": "number"
            },
            "maxLength": {
              "type": "number"
            },
            "pattern": {
              "type": "string"
            }
          },
          "additionalProperties": false
        }
      },
      "required": [
        "label",
        "value"
      ],
      "additionalProperties": false,
      "description": "A checkbox bound to a true/false $variable."
    },
    "Table": {
      "type": "object",
      "properties": {
        "columns": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "rows": {
          "type": "array",
          "items": {
            "type": "array",
            "items": {
              "type": [
                "string",
                "number",
                "null"
              ]
            }
          }
        },
        "caption": {
          "type": "string"
        }
      },
      "required": [
        "columns",
        "rows"
      ],
      "additionalProperties": false,
      "description": "Rows of cells under column headers."
    },
    "Chart": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "column",
            "line",
            "pie"
          ]
        },
        "caption": {
          "type": "string"
        },
        "labels": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "series": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "label": {
                "type": "string"
              },
              "values": {
                "type": "array",
                "items": {
                  "type": [
                    "number",
                    "null"
                  ]
                }
              }
            },
            "required": [
              "label",
              "values"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "kind",
        "caption",
        "labels",
        "series"
      ],
      "additionalProperties": false,
      "description": "A column, line or pie chart over labelled buckets, with its figures as a table."
    },
    "ItemList": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "title": {
                "type": "string"
              },
              "type": {
                "type": "string"
              },
              "workspaceId": {
                "type": "string"
              }
            },
            "required": [
              "id",
              "title"
            ],
            "additionalProperties": false
          }
        },
        "empty": {
          "type": "string"
        }
      },
      "required": [
        "items"
      ],
      "additionalProperties": false,
      "description": "Nix items that open on click. Pass Query results (search.results, items.items), never typed-out titles."
    },
    "Claim": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string"
        },
        "sources": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "title": {
                "type": "string"
              }
            },
            "required": [
              "id",
              "title"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false,
      "description": "A sentence or short paragraph of a report with the Nix items it rests on, each as {id, title} from an item you read this turn. Use it for every factual statement in a sourced report."
    },
    "DecisionTable": {
      "type": "object",
      "properties": {
        "caption": {
          "type": "string"
        },
        "options": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "criteria": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "label": {
                "type": "string"
              },
              "weight": {
                "type": "number"
              }
            },
            "required": [
              "label"
            ],
            "additionalProperties": false
          }
        },
        "cells": {
          "type": "array",
          "items": {
            "type": "array",
            "items": {
              "type": [
                "string",
                "number",
                "boolean",
                "null"
              ]
            }
          }
        },
        "recommendation": {
          "type": "object",
          "properties": {
            "option": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            }
          },
          "required": [
            "option",
            "reason"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "caption",
        "options",
        "criteria",
        "cells"
      ],
      "additionalProperties": false,
      "description": "Options compared on criteria: one row per criterion, one column per option. cells[row][column] is text, a rating number or true/false (shown Yes/No). A criterion with a weight adds a weighted score row (ratings and Yes count 1 to the rating). recommendation highlights the pick and why."
    },
    "LiveTracker": {
      "type": "object",
      "properties": {
        "caption": {
          "type": "string"
        },
        "columns": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "label": {
                "type": "string"
              },
              "key": {
                "type": "string"
              }
            },
            "required": [
              "label",
              "key"
            ],
            "additionalProperties": false
          }
        },
        "rows": {
          "type": "array",
          "items": {}
        },
        "refresh": {
          "$ref": "#/$defs/ActionExpression"
        }
      },
      "required": [
        "caption",
        "columns",
        "rows",
        "refresh"
      ],
      "additionalProperties": false,
      "description": "A table over live Query rows that shows when it was last updated and has a Refresh button. rows is a Query result (items.items); each column reads a row field or property by key (\"title\" links to the item). refresh is Action([@Run(query)])."
    },
    "Form": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "submit": {},
        "fields": {
          "type": "array",
          "items": {}
        }
      },
      "required": [
        "name",
        "submit",
        "fields"
      ],
      "additionalProperties": false,
      "description": "Groups inputs whose rules are checked when submit (a Button) is pressed; the action runs only when every field passes."
    }
  },
  "functions": {
    "Today": {
      "description": "Today's date in the owner's time zone, as yyyy-MM-dd.",
      "params": {
        "type": "object",
        "properties": {},
        "additionalProperties": false
      },
      "returns": {
        "type": "string"
      }
    },
    "AddDays": {
      "description": "The yyyy-MM-dd day n days after day (n may be negative).",
      "params": {
        "type": "object",
        "properties": {
          "day": {
            "type": "string"
          },
          "n": {
            "type": "number"
          }
        },
        "required": [
          "day",
          "n"
        ],
        "additionalProperties": false
      },
      "returns": {
        "type": "string"
      }
    },
    "DaysBetween": {
      "description": "Whole days from one yyyy-MM-dd day to another; negative when to is earlier.",
      "params": {
        "type": "object",
        "properties": {
          "from": {
            "type": "string"
          },
          "to": {
            "type": "string"
          }
        },
        "required": [
          "from",
          "to"
        ],
        "additionalProperties": false
      },
      "returns": {
        "type": "number"
      }
    },
    "FormatDate": {
      "description": "A yyyy-MM-dd day for reading: \"short\" (Sep 1, 2026), \"long\" or \"weekday\".",
      "params": {
        "type": "object",
        "properties": {
          "day": {
            "type": "string"
          },
          "style": {
            "type": "string",
            "enum": [
              "short",
              "long",
              "weekday"
            ]
          }
        },
        "required": [
          "day"
        ],
        "additionalProperties": false
      },
      "returns": {
        "type": "string"
      }
    }
  }
} as unknown as LibraryJSONSchema;
