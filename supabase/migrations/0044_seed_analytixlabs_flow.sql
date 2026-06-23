-- Seeds the AnalytixLabs WhatsApp chatbot flow (course discovery + lead capture
-- + counselor handoff + feedback). Built from the flow spec. Inactive by default —
-- review it in the Flows tab, test in the simulator, then toggle Active.
--
-- Idempotent: removes any prior copy (by id or name) before inserting.

delete from wa_flows where id = 'a1ab1ab5-0000-4000-8000-000000000044' or name = 'AnalytixLabs — Main Chatbot';

insert into wa_flows (id, name, active, trigger_keywords, platform, primary_kb_tag, graph)
values (
  'a1ab1ab5-0000-4000-8000-000000000044',
  'AnalytixLabs — Main Chatbot',
  false,
  array['hi','hello','hey','start','menu','course','courses'],
  'whatsapp',
  null,
  $json${
  "nodes": [
    {
      "id": "start",
      "type": "start",
      "position": {
        "x": 40,
        "y": 380
      },
      "data": {}
    },
    {
      "id": "hours",
      "type": "hours",
      "position": {
        "x": 300,
        "y": 380
      },
      "data": {
        "start": 10,
        "end": 19
      }
    },
    {
      "id": "offline",
      "type": "message",
      "position": {
        "x": 300,
        "y": 600
      },
      "data": {
        "text": "⏰ Our team is currently offline.\n\nOur working hours are *10:00 AM – 6:30 PM* (Mon–Sat). You can still explore our programs right here, or visit https://www.analytixlabs.co.in/ anytime.\n\nLet's continue! 👇"
      }
    },
    {
      "id": "greet",
      "type": "message",
      "position": {
        "x": 560,
        "y": 380
      },
      "data": {
        "text": "Thank you for contacting *AnalytixLabs*! 🎓\n\nWe're here to help you find the right Data & AI program. Let's start with a few quick details. 👇"
      }
    },
    {
      "id": "askName",
      "type": "ask",
      "position": {
        "x": 820,
        "y": 380
      },
      "data": {
        "question": "To get started, may I know your *name*? 🙂",
        "attribute": "name",
        "validate": "none",
        "reminders": [
          {
            "minutes": 5,
            "text": "We're currently waiting for your response 🙂 Just reply to continue — we'd love to help you!"
          }
        ]
      }
    },
    {
      "id": "askEmail",
      "type": "ask",
      "position": {
        "x": 1080,
        "y": 380
      },
      "data": {
        "question": "Thanks! 🙌 What's your *email address*? 📧",
        "attribute": "email",
        "validate": "email",
        "retryText": "That doesn't look like a valid email — could you re-check and send it again? 🙂"
      }
    },
    {
      "id": "askCity",
      "type": "ask",
      "position": {
        "x": 1340,
        "y": 380
      },
      "data": {
        "question": "Got it! Which *city* are you in? 📍",
        "attribute": "city",
        "validate": "city",
        "retryText": "Hmm, I didn't catch that — could you share your city name? 📍"
      }
    },
    {
      "id": "askMode",
      "type": "buttons",
      "position": {
        "x": 1600,
        "y": 380
      },
      "data": {
        "text": "How would you prefer to learn? 👇",
        "saveAs": "mode",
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
            "id": "selfpaced",
            "title": "Self-Paced"
          }
        ]
      }
    },
    {
      "id": "menu",
      "type": "list",
      "position": {
        "x": 1880,
        "y": 380
      },
      "data": {
        "text": "What would you like to do today? 👇",
        "buttonText": "Main menu",
        "rows": [
          {
            "id": "courses",
            "title": "Know more about Courses"
          },
          {
            "id": "counselor",
            "title": "Talk to a Counselor"
          },
          {
            "id": "queries",
            "title": "Other Queries"
          },
          {
            "id": "removefaq",
            "title": "Remove FAQ"
          }
        ]
      }
    },
    {
      "id": "courseList",
      "type": "list",
      "position": {
        "x": 2160,
        "y": 120
      },
      "data": {
        "text": "Great choice! 📚 Which program would you like to explore?",
        "buttonText": "View courses",
        "rows": [
          {
            "id": "ds_genai",
            "title": "Data Science & GenAI"
          },
          {
            "id": "da_ai",
            "title": "Data Analytics with AI"
          },
          {
            "id": "fullstack_ai",
            "title": "Full Stack AI Course"
          },
          {
            "id": "analytics_edge",
            "title": "Analytics Edge"
          },
          {
            "id": "exec_cert",
            "title": "Executive Certification"
          }
        ]
      }
    },
    {
      "id": "c_ds_genai",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 20
      },
      "data": {
        "text": "📘 *Data Science & GenAI*\n\nHere's the detailed brochure with curriculum, fees & placement info:\nhttps://drive.google.com/file/d/1m6Ql46eRtA-rOqZMZbsLmTIXWNTi_H3h/view"
      }
    },
    {
      "id": "c_da_ai",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 110
      },
      "data": {
        "text": "📘 *Data Analytics with AI*\n\nHere's the detailed brochure:\nhttps://drive.google.com/file/d/1BcND4J8E5ceTVf9SX2noFJjrZIKqtxlw/view"
      }
    },
    {
      "id": "c_fullstack",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 200
      },
      "data": {
        "text": "📘 *Full Stack AI Course*\n\nHere's the detailed brochure:\nhttps://drive.google.com/file/d/1LjCZ3-x0OGEU53eLC4BqU4SlMr0eW4U6/view"
      }
    },
    {
      "id": "c_edge",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 290
      },
      "data": {
        "text": "📘 *Analytics Edge*\n\nHere's the detailed brochure:\nhttps://drive.google.com/file/d/1dLAm-wPKuVlR5m1_NH8kLfHHfTL3eGZ8/view"
      }
    },
    {
      "id": "c_exec",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 380
      },
      "data": {
        "text": "📘 *Executive Certification in Data Science*\n\nHere's the detailed brochure:\nhttps://drive.google.com/file/d/1UWkYCYVGHWTLbcQAchGvcgqJiS7mzXB2/view"
      }
    },
    {
      "id": "postBrochure",
      "type": "buttons",
      "position": {
        "x": 2720,
        "y": 200
      },
      "data": {
        "text": "Would you like to connect with a counselor to learn more? 👇",
        "buttons": [
          {
            "id": "yes",
            "title": "Yes, please"
          },
          {
            "id": "no",
            "title": "No, thanks"
          }
        ]
      }
    },
    {
      "id": "handoffCounselor",
      "type": "handoff",
      "position": {
        "x": 3000,
        "y": 120
      },
      "data": {
        "text": "We're connecting you with our counseling team shortly! 🙌 Someone will reach out to you right here."
      }
    },
    {
      "id": "feedback",
      "type": "list",
      "position": {
        "x": 3000,
        "y": 320
      },
      "data": {
        "text": "Before you go — how would you rate your experience with us today?",
        "buttonText": "Rate us",
        "rows": [
          {
            "id": "excellent",
            "title": "Excellent"
          },
          {
            "id": "good",
            "title": "Good"
          },
          {
            "id": "average",
            "title": "Average"
          },
          {
            "id": "notsatisfied",
            "title": "Not Satisfied"
          }
        ]
      }
    },
    {
      "id": "thankYou",
      "type": "message",
      "position": {
        "x": 3280,
        "y": 240
      },
      "data": {
        "text": "Thank you for your feedback! 🙏\n\nThank you for contacting *AnalytixLabs* — have a nice day! 😊"
      }
    },
    {
      "id": "escalateSenior",
      "type": "handoff",
      "position": {
        "x": 3280,
        "y": 420
      },
      "data": {
        "text": "We're sorry to hear that. 🙏 We're assigning a *senior counselor* who'll reach out to you shortly to make things right."
      }
    },
    {
      "id": "askQualification",
      "type": "ask",
      "position": {
        "x": 2160,
        "y": 560
      },
      "data": {
        "question": "Let's get you the right guidance. 🎯\n\nWhat's your *highest academic qualification*?",
        "attribute": "qualification",
        "validate": "none"
      }
    },
    {
      "id": "askExperience",
      "type": "ask",
      "position": {
        "x": 2440,
        "y": 560
      },
      "data": {
        "question": "How many *years of work experience* do you have? (Reply 0 if you're a fresher) 💼",
        "attribute": "experience",
        "validate": "none"
      }
    },
    {
      "id": "askObjective",
      "type": "buttons",
      "position": {
        "x": 2720,
        "y": 560
      },
      "data": {
        "text": "What's your main *learning objective*? 👇",
        "saveAs": "objective",
        "buttons": [
          {
            "id": "upskill",
            "title": "Upskilling"
          },
          {
            "id": "career_start",
            "title": "Career Start"
          },
          {
            "id": "transition",
            "title": "Mid-career shift"
          }
        ]
      }
    },
    {
      "id": "handoffCounselor2",
      "type": "handoff",
      "position": {
        "x": 3000,
        "y": 560
      },
      "data": {
        "text": "Perfect — thank you! 🙌 Our counselor will reach out shortly with a learning path tailored to your goals."
      }
    },
    {
      "id": "queryMsg",
      "type": "message",
      "position": {
        "x": 2160,
        "y": 780
      },
      "data": {
        "text": "Thanks for reaching out! 🙌"
      }
    },
    {
      "id": "askQuery",
      "type": "ask",
      "position": {
        "x": 2440,
        "y": 780
      },
      "data": {
        "question": "Please type your query below and our team will assist you. 💬",
        "attribute": "query",
        "validate": "none",
        "reminders": [
          {
            "minutes": 10,
            "text": "This session has ended as we haven't received a response. Feel free to message us anytime — we're always here to help! 👋"
          }
        ]
      }
    },
    {
      "id": "handoffQuery",
      "type": "handoff",
      "position": {
        "x": 2720,
        "y": 780
      },
      "data": {
        "text": "Thank you! 🙏 Our team will get back to you shortly, right here."
      }
    },
    {
      "id": "removeFaq",
      "type": "tag",
      "position": {
        "x": 2160,
        "y": 960
      },
      "data": {
        "tag": "faq_opt_out"
      }
    },
    {
      "id": "removeFaqMsg",
      "type": "message",
      "position": {
        "x": 2440,
        "y": 960
      },
      "data": {
        "text": "Done! ✅ You've been removed from our FAQ updates — you won't receive further FAQ messages.\n\nYou can message us anytime if you change your mind. 👋"
      }
    },
    {
      "id": "end",
      "type": "end",
      "position": {
        "x": 3560,
        "y": 380
      },
      "data": {}
    }
  ],
  "edges": [
    {
      "id": "e1",
      "source": "start",
      "sourceHandle": null,
      "target": "hours"
    },
    {
      "id": "e2",
      "source": "hours",
      "sourceHandle": "open",
      "target": "greet"
    },
    {
      "id": "e3",
      "source": "hours",
      "sourceHandle": "closed",
      "target": "offline"
    },
    {
      "id": "e4",
      "source": "offline",
      "sourceHandle": null,
      "target": "greet"
    },
    {
      "id": "e5",
      "source": "greet",
      "sourceHandle": null,
      "target": "askName"
    },
    {
      "id": "e6",
      "source": "askName",
      "sourceHandle": null,
      "target": "askEmail"
    },
    {
      "id": "e7",
      "source": "askEmail",
      "sourceHandle": null,
      "target": "askCity"
    },
    {
      "id": "e8",
      "source": "askCity",
      "sourceHandle": null,
      "target": "askMode"
    },
    {
      "id": "e9",
      "source": "askMode",
      "sourceHandle": "classroom",
      "target": "menu"
    },
    {
      "id": "e10",
      "source": "askMode",
      "sourceHandle": "online",
      "target": "menu"
    },
    {
      "id": "e11",
      "source": "askMode",
      "sourceHandle": "selfpaced",
      "target": "menu"
    },
    {
      "id": "e12",
      "source": "menu",
      "sourceHandle": "courses",
      "target": "courseList"
    },
    {
      "id": "e13",
      "source": "menu",
      "sourceHandle": "counselor",
      "target": "askQualification"
    },
    {
      "id": "e14",
      "source": "menu",
      "sourceHandle": "queries",
      "target": "queryMsg"
    },
    {
      "id": "e15",
      "source": "menu",
      "sourceHandle": "removefaq",
      "target": "removeFaq"
    },
    {
      "id": "e16",
      "source": "courseList",
      "sourceHandle": "ds_genai",
      "target": "c_ds_genai"
    },
    {
      "id": "e17",
      "source": "courseList",
      "sourceHandle": "da_ai",
      "target": "c_da_ai"
    },
    {
      "id": "e18",
      "source": "courseList",
      "sourceHandle": "fullstack_ai",
      "target": "c_fullstack"
    },
    {
      "id": "e19",
      "source": "courseList",
      "sourceHandle": "analytics_edge",
      "target": "c_edge"
    },
    {
      "id": "e20",
      "source": "courseList",
      "sourceHandle": "exec_cert",
      "target": "c_exec"
    },
    {
      "id": "e21",
      "source": "c_ds_genai",
      "sourceHandle": null,
      "target": "postBrochure"
    },
    {
      "id": "e22",
      "source": "c_da_ai",
      "sourceHandle": null,
      "target": "postBrochure"
    },
    {
      "id": "e23",
      "source": "c_fullstack",
      "sourceHandle": null,
      "target": "postBrochure"
    },
    {
      "id": "e24",
      "source": "c_edge",
      "sourceHandle": null,
      "target": "postBrochure"
    },
    {
      "id": "e25",
      "source": "c_exec",
      "sourceHandle": null,
      "target": "postBrochure"
    },
    {
      "id": "e26",
      "source": "postBrochure",
      "sourceHandle": "yes",
      "target": "handoffCounselor"
    },
    {
      "id": "e27",
      "source": "postBrochure",
      "sourceHandle": "no",
      "target": "feedback"
    },
    {
      "id": "e28",
      "source": "feedback",
      "sourceHandle": "excellent",
      "target": "thankYou"
    },
    {
      "id": "e29",
      "source": "feedback",
      "sourceHandle": "good",
      "target": "thankYou"
    },
    {
      "id": "e30",
      "source": "feedback",
      "sourceHandle": "average",
      "target": "thankYou"
    },
    {
      "id": "e31",
      "source": "feedback",
      "sourceHandle": "notsatisfied",
      "target": "escalateSenior"
    },
    {
      "id": "e32",
      "source": "thankYou",
      "sourceHandle": null,
      "target": "end"
    },
    {
      "id": "e33",
      "source": "askQualification",
      "sourceHandle": null,
      "target": "askExperience"
    },
    {
      "id": "e34",
      "source": "askExperience",
      "sourceHandle": null,
      "target": "askObjective"
    },
    {
      "id": "e35",
      "source": "askObjective",
      "sourceHandle": "upskill",
      "target": "handoffCounselor2"
    },
    {
      "id": "e36",
      "source": "askObjective",
      "sourceHandle": "career_start",
      "target": "handoffCounselor2"
    },
    {
      "id": "e37",
      "source": "askObjective",
      "sourceHandle": "transition",
      "target": "handoffCounselor2"
    },
    {
      "id": "e38",
      "source": "queryMsg",
      "sourceHandle": null,
      "target": "askQuery"
    },
    {
      "id": "e39",
      "source": "askQuery",
      "sourceHandle": null,
      "target": "handoffQuery"
    },
    {
      "id": "e40",
      "source": "removeFaq",
      "sourceHandle": null,
      "target": "removeFaqMsg"
    },
    {
      "id": "e41",
      "source": "removeFaqMsg",
      "sourceHandle": null,
      "target": "end"
    }
  ]
}$json$::jsonb
);
