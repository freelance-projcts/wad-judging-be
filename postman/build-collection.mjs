// Generates WAD-Judging-System.postman_collection.json. Run: node postman/build-collection.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const json = { key: "Content-Type", value: "application/json" };
const mode = (value) => ({ key: "X-Grouping-Mode", value, description: "1 = province, 2 = club, 3 = age-grouped club" });

/** Saves a value from the JSON response into a collection variable for the next requests. */
const save = (...pairs) => [
  {
    listen: "test",
    script: {
      type: "text/javascript",
      exec: [
        "const res = pm.response.json();",
        ...pairs.map(([variable, path]) => `if (${path} !== undefined) pm.collectionVariables.set("${variable}", ${path});`),
      ],
    },
  },
];

function request(name, method, path, { body, headers = [], query = [], description, events } = {}) {
  const [pathname] = path.split("?");
  return {
    name,
    ...(events ? { event: events } : {}),
    request: {
      method,
      header: [...(body ? [json] : []), ...headers],
      ...(description ? { description } : {}),
      ...(body ? { body: { mode: "raw", raw: JSON.stringify(body, null, 2), options: { raw: { language: "json" } } } } : {}),
      url: {
        raw: `{{baseUrl}}${path}${query.length ? "?" + query.map((q) => `${q.key}=${q.value}`).join("&") : ""}`,
        host: ["{{baseUrl}}"],
        path: pathname.split("/").filter(Boolean),
        ...(query.length ? { query } : {}),
      },
    },
  };
}

const q = (key, value, description) => ({ key, value, ...(description ? { description } : {}) });

const collection = {
  info: {
    name: "WAD Judging System",
    description:
      "Run 'Auth > Login' first - it stores {{token}}. 'Performances > List' stores the Performance 1/2 ids. Create requests store the ids they create ({{ageGroupId}}, {{clubId}}, {{eventId}}, {{studentId}}, {{selectionId}}) for the requests after them.\n\nX-Grouping-Mode header: 1 = province (default), 2 = club, 3 = age-grouped club. Mode 3 only has All Rounders and Performance Two results.",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] },
  variable: [
    { key: "baseUrl", value: "http://localhost:3000/api" },
    { key: "token", value: "" },
    { key: "performanceOneId", value: "" },
    { key: "performanceTwoId", value: "" },
    { key: "ageGroupId", value: "" },
    { key: "clubId", value: "" },
    { key: "eventId", value: "" },
    { key: "studentId", value: "" },
    { key: "selectionId", value: "" },
  ],
  item: [
    {
      name: "Auth",
      item: [
        request("Login", "POST", "/auth/login", {
          body: { email: "admin@wadjudging.test", password: "Admin@12345" },
          events: save(["token", "res.token"]),
        }),
      ],
    },
    {
      name: "Performances",
      item: [
        request("List performances", "GET", "/performances", {
          events: save(
            ["performanceOneId", "(res.performances.find((p) => p.order === 1) || {}).id"],
            ["performanceTwoId", "(res.performances.find((p) => p.order === 2) || {}).id"]
          ),
        }),
      ],
    },
    {
      name: "Age Groups",
      item: [
        request("List age groups", "GET", "/age-groups", { description: 'The default "Open" group is always listed first.' }),
        request("Create age group (admin)", "POST", "/age-groups", {
          body: { name: "Under 19" },
          events: save(["ageGroupId", "res.ageGroup && res.ageGroup.id"]),
        }),
        request("Rename age group (admin)", "PATCH", "/age-groups/{{ageGroupId}}", { body: { name: "Under 19 (U19)" } }),
      ],
    },
    {
      name: "Clubs",
      item: [
        request("Create club (admin)", "POST", "/clubs", {
          body: { name: "Colombo Gymnastics Club" },
          events: save(["clubId", "res.club && res.club.id"]),
        }),
        request("List clubs", "GET", "/clubs"),
      ],
    },
    {
      name: "Events",
      item: [
        request("Create event for an age group (admin)", "POST", "/events", {
          body: { name: "Floor Exercises", gender: "MALE", ageGroupId: "{{ageGroupId}}", supportsMultipleRounds: false },
          events: save(["eventId", "res.event && res.event.id"]),
          description: 'ageGroupId is optional - omit it for an "Open" event. Names are unique per name + gender + age group.',
        }),
        request("Create Open event (no ageGroupId) (admin)", "POST", "/events", {
          body: { name: "Rings", gender: "MALE" },
        }),
        request("Update event age group (admin)", "PATCH", "/events/{{eventId}}", {
          body: { name: "Floor Exercises", gender: "MALE", ageGroupId: "{{ageGroupId}}" },
          description: 'Omit ageGroupId to leave it unchanged; send null to reset it to "Open".',
        }),
        request("List events by age group", "GET", "/events", { query: [q("ageGroupId", "{{ageGroupId}}"), q("gender", "MALE")] }),
      ],
    },
    {
      name: "Students",
      item: [
        request("Create student - province mode (admin)", "POST", "/students", {
          headers: [mode("1")],
          body: { code: "S-P001", fullName: "Province Student", gender: "MALE", province: "WESTERN", team: "A" },
        }),
        request("Create student - club mode (admin)", "POST", "/students", {
          headers: [mode("2")],
          body: { code: "S-C001", fullName: "Club Student", gender: "MALE", clubId: "{{clubId}}", team: "A" },
        }),
        request("Create student - age-grouped club mode (admin)", "POST", "/students", {
          headers: [mode("3")],
          body: {
            code: "S-AG001",
            fullName: "Age Group Student",
            gender: "MALE",
            clubId: "{{clubId}}",
            ageGroupId: "{{ageGroupId}}",
            team: "A",
          },
          events: save(["studentId", "res.student && res.student.id"]),
          description: 'Mode 3 requires clubId like mode 2. ageGroupId is optional - omitted means "Open".',
        }),
        request("Update student age group (admin)", "PATCH", "/students/{{studentId}}", { body: { ageGroupId: "{{ageGroupId}}" } }),
        request("List students by age group", "GET", "/students", {
          headers: [mode("3")],
          query: [q("ageGroupId", "{{ageGroupId}}"), q("clubId", "{{clubId}}"), q("page", "1"), q("pageSize", "20")],
        }),
      ],
    },
    {
      name: "Performance 1 marks (age-grouped club)",
      item: [
        request("Marks roster - Performance 1", "GET", "/age-groups/marks", {
          query: [
            q("performanceId", "{{performanceOneId}}"),
            q("eventId", "{{eventId}}"),
            q("ageGroupId", "{{ageGroupId}}", "optional"),
            q("clubId", "{{clubId}}", "optional"),
            q("page", "1"),
            q("pageSize", "20"),
          ],
          description: "Dropdown-driven roster: performance + event + age group + club. Club students eligible for the event only.",
        }),
        request("Add Performance 1 mark", "POST", "/marks", {
          body: {
            studentId: "{{studentId}}",
            eventId: "{{eventId}}",
            performanceId: "{{performanceOneId}}",
            scores: {
              D: 5.5, DSupervisor: "Nimal",
              E1: 8.2, E1Supervisor: "Kamal",
              E2: 8.4, E2Supervisor: "Sunil",
              E3: 8.1, E3Supervisor: "Amal",
              E4: 8.3, E4Supervisor: "Saman",
              P: 0, PSupervisor: "Ruwan",
            },
          },
        }),
      ],
    },
    {
      name: "Performance 2 Selections",
      item: [
        request("Send students to Performance 2", "POST", "/performance-two/selections", {
          body: { eventId: "{{eventId}}", studentIds: ["{{studentId}}"] },
          events: save(["selectionId", "res.selections && res.selections[0] && res.selections[0].id"]),
          description:
            "Judges or admins. Each student must be a club student of the event's gender, in its age group (an Open event takes everyone). Re-selecting is a no-op.",
        }),
        request("List selections", "GET", "/performance-two/selections", {
          query: [q("eventId", "{{eventId}}"), q("ageGroupId", "{{ageGroupId}}", "optional"), q("clubId", "{{clubId}}", "optional")],
        }),
      ],
    },
    {
      name: "Performance 2 marks (age-grouped club)",
      item: [
        request("Marks roster - Performance 2 (selected students only)", "GET", "/age-groups/marks", {
          query: [
            q("performanceId", "{{performanceTwoId}}"),
            q("eventId", "{{eventId}}"),
            q("ageGroupId", "{{ageGroupId}}", "optional"),
            q("clubId", "{{clubId}}", "optional"),
          ],
        }),
        request("Add Performance 2 mark", "POST", "/marks", {
          body: {
            studentId: "{{studentId}}",
            eventId: "{{eventId}}",
            performanceId: "{{performanceTwoId}}",
            scores: {
              D: 6.0, DSupervisor: "Nimal",
              E1: 8.5, E1Supervisor: "Kamal",
              E2: 8.6, E2Supervisor: "Sunil",
              E3: 8.4, E3Supervisor: "Amal",
              E4: 8.7, E4Supervisor: "Saman",
              P: 0, PSupervisor: "Ruwan",
            },
          },
        }),
      ],
    },
    {
      name: "Results (age-grouped club, mode 3)",
      item: [
        request("All Rounders - age-group leaderboard", "GET", "/results/all-rounders", {
          headers: [mode("3")],
          query: [q("clubId", "{{clubId}}"), q("eventId", "{{eventId}}"), q("ageGroupId", "{{ageGroupId}}")],
          description:
            "Filtered to the dropdowns picked (club, event, age group - each optional). Separate Performance 1 / Performance 2 totals; ranked on the P2 total once anyone in the age group has a P2 mark, P1 total before that.",
        }),
        request("Performance Two - selected students", "GET", "/results/performance-two", {
          headers: [mode("3")],
          query: [q("eventId", "{{eventId}}"), q("ageGroupId", "{{ageGroupId}}", "optional"), q("clubId", "{{clubId}}", "optional")],
          description: "Students sent through for this event, per age group, ranked on their P2 score (unscored last, rank null).",
        }),
        request("Team Performance - not available in mode 3 (400)", "GET", "/results/team-performance", {
          headers: [mode("3")],
          query: [q("eventId", "{{eventId}}")],
        }),
      ],
    },
    {
      name: "Undo / cleanup (run as needed)",
      description: "Kept last so running the collection top to bottom doesn't undo the setup the other requests rely on.",
      item: [
        request("Remove Performance 2 selection", "DELETE", "/performance-two/selections/{{selectionId}}", {
          description: "409 once the student has Performance 2 marks for that event.",
        }),
        request("Reset student age group to Open (admin)", "PATCH", "/students/{{studentId}}", { body: { ageGroupId: null } }),
        request("Delete age group (admin)", "DELETE", "/age-groups/{{ageGroupId}}", {
          description: 'Blocked (409) for the default "Open" group and for groups students or events are assigned to.',
        }),
      ],
    },
  ],
};

const out = fileURLToPath(new URL("./WAD-Judging-System.postman_collection.json", import.meta.url));
writeFileSync(out, JSON.stringify(collection, null, 2) + "\n");
console.log(`Wrote ${out}`);
