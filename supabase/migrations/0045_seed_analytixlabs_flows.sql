-- Seeds the two remaining AnalytixLabs flows from the flow spreadsheet:
--   • PPC Post-Form Qualifier — 4 questions after a website/LP form submission,
--     tags Semi-Qualified after Q2 and New-Qualified after Q4, and routes a
--     WhatsApp notify-preference straight to an agent.
--   • GenAI Masterclass Form — 4-question qualifier for the GenAI masterclass.
-- Both seeded INACTIVE — review in Flows, test in the simulator, then activate.
-- Their real trigger is the entry point (PPC form automation / GenAI ad), so wire
-- them via an ad→flow binding or an arm-on-broadcast; the keywords are a fallback.
-- Idempotent (delete by id/name, then insert).

delete from wa_flows where id = 'a1ab1ab5-0000-4000-8000-000000000045' or name = 'AnalytixLabs — PPC Post-Form Qualifier';

insert into wa_flows (id, name, active, trigger_keywords, platform, primary_kb_tag, graph)
values (
  'a1ab1ab5-0000-4000-8000-000000000045',
  'AnalytixLabs — PPC Post-Form Qualifier',
  false,
  array['ppc','form submitted','signed up','continue setup'],
  'whatsapp',
  null,
  $json${
  "nodes": [
    {
      "id": "start",
      "type": "start",
      "position": {
        "x": 40,
        "y": 360
      },
      "data": {}
    },
    {
      "id": "welcome",
      "type": "message",
      "position": {
        "x": 300,
        "y": 360
      },
      "data": {
        "text": "Thank you for filling out the signup form! 🙌 We appreciate your interest in our program.\n\nJust a few more details — it'll only take 30 seconds. 👇"
      }
    },
    {
      "id": "q1",
      "type": "buttons",
      "position": {
        "x": 560,
        "y": 360
      },
      "data": {
        "text": "Are you seeking a change in your career or job?",
        "saveAs": "career_goal",
        "buttons": [
          {
            "id": "career_change",
            "title": "Career Change"
          },
          {
            "id": "start_career",
            "title": "Start a career"
          },
          {
            "id": "skill_upgrade",
            "title": "Skill Upgradation"
          }
        ]
      }
    },
    {
      "id": "q2",
      "type": "buttons",
      "position": {
        "x": 820,
        "y": 360
      },
      "data": {
        "text": "What type of programs are you interested in?",
        "saveAs": "program_type",
        "buttons": [
          {
            "id": "certification",
            "title": "Certification"
          },
          {
            "id": "short_term",
            "title": "Short Term courses"
          }
        ]
      }
    },
    {
      "id": "tagSemi",
      "type": "tag",
      "position": {
        "x": 1080,
        "y": 360
      },
      "data": {
        "tag": "semi_qualified"
      }
    },
    {
      "id": "q3",
      "type": "buttons",
      "position": {
        "x": 1340,
        "y": 360
      },
      "data": {
        "text": "What's your preferred mode of learning?",
        "saveAs": "learning_mode",
        "buttons": [
          {
            "id": "classroom",
            "title": "Classroom"
          },
          {
            "id": "online",
            "title": "Live Online"
          },
          {
            "id": "blended",
            "title": "Blended e-Learning"
          }
        ]
      }
    },
    {
      "id": "q4",
      "type": "buttons",
      "position": {
        "x": 1600,
        "y": 360
      },
      "data": {
        "text": "Lastly, how would you like to be notified about course details?",
        "saveAs": "notify_pref",
        "buttons": [
          {
            "id": "whatsapp",
            "title": "WhatsApp"
          },
          {
            "id": "email",
            "title": "Email"
          },
          {
            "id": "call",
            "title": "Call"
          }
        ]
      }
    },
    {
      "id": "tagQual",
      "type": "tag",
      "position": {
        "x": 1860,
        "y": 360
      },
      "data": {
        "tag": "new_qualified"
      }
    },
    {
      "id": "notifyCond",
      "type": "condition",
      "position": {
        "x": 2120,
        "y": 360
      },
      "data": {
        "attribute": "notify_pref",
        "op": "equals",
        "value": "WhatsApp"
      }
    },
    {
      "id": "handoff",
      "type": "handoff",
      "position": {
        "x": 2380,
        "y": 260
      },
      "data": {
        "text": "Thank you for choosing your preferred options! 🙌 Our team will reach out to you here on WhatsApp shortly."
      }
    },
    {
      "id": "thankYou",
      "type": "message",
      "position": {
        "x": 2380,
        "y": 460
      },
      "data": {
        "text": "Thank you for choosing your preferred options! 🙌 Our team will contact you shortly."
      }
    },
    {
      "id": "end",
      "type": "end",
      "position": {
        "x": 2640,
        "y": 460
      },
      "data": {}
    }
  ],
  "edges": [
    {
      "id": "e1",
      "source": "start",
      "sourceHandle": null,
      "target": "welcome"
    },
    {
      "id": "e2",
      "source": "welcome",
      "sourceHandle": null,
      "target": "q1"
    },
    {
      "id": "e3",
      "source": "q1",
      "sourceHandle": "career_change",
      "target": "q2"
    },
    {
      "id": "e4",
      "source": "q1",
      "sourceHandle": "start_career",
      "target": "q2"
    },
    {
      "id": "e5",
      "source": "q1",
      "sourceHandle": "skill_upgrade",
      "target": "q2"
    },
    {
      "id": "e6",
      "source": "q2",
      "sourceHandle": "certification",
      "target": "tagSemi"
    },
    {
      "id": "e7",
      "source": "q2",
      "sourceHandle": "short_term",
      "target": "tagSemi"
    },
    {
      "id": "e8",
      "source": "tagSemi",
      "sourceHandle": null,
      "target": "q3"
    },
    {
      "id": "e9",
      "source": "q3",
      "sourceHandle": "classroom",
      "target": "q4"
    },
    {
      "id": "e10",
      "source": "q3",
      "sourceHandle": "online",
      "target": "q4"
    },
    {
      "id": "e11",
      "source": "q3",
      "sourceHandle": "blended",
      "target": "q4"
    },
    {
      "id": "e12",
      "source": "q4",
      "sourceHandle": "whatsapp",
      "target": "tagQual"
    },
    {
      "id": "e13",
      "source": "q4",
      "sourceHandle": "email",
      "target": "tagQual"
    },
    {
      "id": "e14",
      "source": "q4",
      "sourceHandle": "call",
      "target": "tagQual"
    },
    {
      "id": "e15",
      "source": "tagQual",
      "sourceHandle": null,
      "target": "notifyCond"
    },
    {
      "id": "e16",
      "source": "notifyCond",
      "sourceHandle": "yes",
      "target": "handoff"
    },
    {
      "id": "e17",
      "source": "notifyCond",
      "sourceHandle": "no",
      "target": "thankYou"
    },
    {
      "id": "e18",
      "source": "thankYou",
      "sourceHandle": null,
      "target": "end"
    }
  ]
}$json$::jsonb
);

delete from wa_flows where id = 'a1ab1ab5-0000-4000-8000-000000000046' or name = 'AnalytixLabs — GenAI Masterclass Form';

insert into wa_flows (id, name, active, trigger_keywords, platform, primary_kb_tag, graph)
values (
  'a1ab1ab5-0000-4000-8000-000000000046',
  'AnalytixLabs — GenAI Masterclass Form',
  false,
  array['genai','gen ai','ai masterclass','masterclass'],
  'whatsapp',
  null,
  $json${
  "nodes": [
    {
      "id": "start",
      "type": "start",
      "position": {
        "x": 40,
        "y": 360
      },
      "data": {}
    },
    {
      "id": "welcome",
      "type": "message",
      "position": {
        "x": 300,
        "y": 360
      },
      "data": {
        "text": "Welcome to the AnalytixLabs *GenAI Masterclass*! 🤖\n\nAnswer 4 quick questions so we can tailor the right plan for you. 👇"
      }
    },
    {
      "id": "q1",
      "type": "list",
      "position": {
        "x": 560,
        "y": 360
      },
      "data": {
        "text": "Q1. What's your primary learning goal?",
        "buttonText": "Select goal",
        "saveAs": "goal",
        "rows": [
          {
            "id": "transition",
            "title": "Career Transition"
          },
          {
            "id": "upskill",
            "title": "Upskill Current Role"
          },
          {
            "id": "fresher",
            "title": "New Career (Fresher)"
          },
          {
            "id": "business",
            "title": "Solve Business Problems"
          },
          {
            "id": "curiosity",
            "title": "Curiosity Learning"
          }
        ]
      }
    },
    {
      "id": "q2",
      "type": "list",
      "position": {
        "x": 820,
        "y": 360
      },
      "data": {
        "text": "Q2. What's your current role & experience?",
        "buttonText": "Select experience",
        "saveAs": "experience",
        "rows": [
          {
            "id": "beginner",
            "title": "Beginner (0-2 yrs)"
          },
          {
            "id": "early",
            "title": "Early Career (2-5 yrs)"
          },
          {
            "id": "mid",
            "title": "Mid-Career (5-10 yrs)"
          },
          {
            "id": "senior",
            "title": "Senior (10+ yrs)"
          },
          {
            "id": "founder",
            "title": "Founder/Self-Employed"
          }
        ]
      }
    },
    {
      "id": "q3",
      "type": "list",
      "position": {
        "x": 1080,
        "y": 360
      },
      "data": {
        "text": "Q3. Where are you in your AI course journey?",
        "buttonText": "Select option",
        "saveAs": "intent",
        "rows": [
          {
            "id": "enroll",
            "title": "Ready to Enroll Now"
          },
          {
            "id": "considering",
            "title": "Considering in 30 Days"
          },
          {
            "id": "guidance",
            "title": "Need Expert Guidance"
          },
          {
            "id": "researching",
            "title": "Just Researching"
          }
        ]
      }
    },
    {
      "id": "q4",
      "type": "list",
      "position": {
        "x": 1340,
        "y": 360
      },
      "data": {
        "text": "Q4. Which AI application matters most for your goals?",
        "buttonText": "Select focus",
        "saveAs": "focus",
        "rows": [
          {
            "id": "automation",
            "title": "Process Automation"
          },
          {
            "id": "analytics",
            "title": "Data Analytics"
          },
          {
            "id": "chatbots",
            "title": "Customer Chatbots"
          },
          {
            "id": "creative",
            "title": "Creative AI Tools"
          },
          {
            "id": "other",
            "title": "Other"
          }
        ]
      }
    },
    {
      "id": "handoff",
      "type": "handoff",
      "position": {
        "x": 1600,
        "y": 360
      },
      "data": {
        "text": "Thank you! 🙌 Based on your answers, our AI expert will reach out shortly with the perfect *GenAI Masterclass* plan for you."
      }
    }
  ],
  "edges": [
    {
      "id": "e1",
      "source": "start",
      "sourceHandle": null,
      "target": "welcome"
    },
    {
      "id": "e2",
      "source": "welcome",
      "sourceHandle": null,
      "target": "q1"
    },
    {
      "id": "e3",
      "source": "q1",
      "sourceHandle": "transition",
      "target": "q2"
    },
    {
      "id": "e4",
      "source": "q1",
      "sourceHandle": "upskill",
      "target": "q2"
    },
    {
      "id": "e5",
      "source": "q1",
      "sourceHandle": "fresher",
      "target": "q2"
    },
    {
      "id": "e6",
      "source": "q1",
      "sourceHandle": "business",
      "target": "q2"
    },
    {
      "id": "e7",
      "source": "q1",
      "sourceHandle": "curiosity",
      "target": "q2"
    },
    {
      "id": "e8",
      "source": "q2",
      "sourceHandle": "beginner",
      "target": "q3"
    },
    {
      "id": "e9",
      "source": "q2",
      "sourceHandle": "early",
      "target": "q3"
    },
    {
      "id": "e10",
      "source": "q2",
      "sourceHandle": "mid",
      "target": "q3"
    },
    {
      "id": "e11",
      "source": "q2",
      "sourceHandle": "senior",
      "target": "q3"
    },
    {
      "id": "e12",
      "source": "q2",
      "sourceHandle": "founder",
      "target": "q3"
    },
    {
      "id": "e13",
      "source": "q3",
      "sourceHandle": "enroll",
      "target": "q4"
    },
    {
      "id": "e14",
      "source": "q3",
      "sourceHandle": "considering",
      "target": "q4"
    },
    {
      "id": "e15",
      "source": "q3",
      "sourceHandle": "guidance",
      "target": "q4"
    },
    {
      "id": "e16",
      "source": "q3",
      "sourceHandle": "researching",
      "target": "q4"
    },
    {
      "id": "e17",
      "source": "q4",
      "sourceHandle": "automation",
      "target": "handoff"
    },
    {
      "id": "e18",
      "source": "q4",
      "sourceHandle": "analytics",
      "target": "handoff"
    },
    {
      "id": "e19",
      "source": "q4",
      "sourceHandle": "chatbots",
      "target": "handoff"
    },
    {
      "id": "e20",
      "source": "q4",
      "sourceHandle": "creative",
      "target": "handoff"
    },
    {
      "id": "e21",
      "source": "q4",
      "sourceHandle": "other",
      "target": "handoff"
    }
  ]
}$json$::jsonb
);
