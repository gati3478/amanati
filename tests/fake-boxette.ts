// fake-boxette.ts — a stand-in for api.boxette.ge/api/v1 on loopback: the endpoints boxette.ts
// calls, answering from `state`, recording every request. Any token but state.token gets 401.
//
// Dated as captured from the live API: the escaped 400 refusal (NO_INVOICE) and code 30 for a
// shipped parcel's edit form (17-11-2026). Every other answer is shaped after the client's types,
// not a capture: a create's {shipmentId} (the field seen in the first live filing, 17-11-2026,
// its envelope not kept), a delete's empty answer and its refusal, the 401's plain text,
// the view, and LIMITS' figures. A test that leans on one proves the script's logic, not Boxette's
// behaviour. check-track's {exists} is as the live API answered on 11-12-2026, for a code it holds
// and for one it does not; a list row as it served one that day is tests/specs.ts's listedParcel.
// From forwarders/boxette.md, each seen live: the edit form keeps no insurance flag, and past
// expected the services are compared in order. Asked for though no refusal was ever seen: a
// write's method and JSON type, a login's two fields, and the country of a track-code check.

export type Request = { method: string; path: string; body: unknown };

export type FakeState = {
  token: string;
  roomCode: string;
  parcels: Record<string, unknown>[];
  refuseWrites?: boolean; // every create/update answers with Boxette's escaped 400
  createAnswer?: unknown; // the data a create answers with; { shipmentId: 999 } when unset
  createAdds?: Record<string, unknown> | Record<string, unknown>[]; // the parcels a create adds to the list, as Boxette's list shows them
  deleteStays?: boolean; // a delete is answered and not applied
  deleteRefused?: boolean; // a delete is refused as Boxette refuses a write, a 400 with its error, and not applied
  loginAnswer?: { status: number; body: string }; // what the login answers with, in place of a token
  failListAfterCreate?: boolean; // the parcel list answers 500 once a create has happened
  writeAnswer?: { status: number; body: string }; // a create/update/delete is applied, then answered with this
  writeStalls?: boolean; // a create/update is applied, its headers sent, and its body never ends
  updateApplies?: boolean; // an update replaces the parcel's edit form with the body sent
  hangs?: string[]; // paths that never answer (the client's timeout ends the wait)
  meAnswer?: unknown; // what the account endpoint answers with, in place of the room code and id
  listAnswer?: unknown; // what the parcel list answers with, in place of the parcels
  trackAnswer?: unknown; // what the track-code check answers with, in place of {exists}
  editAnswer?: { status: number; body: string }; // what every edit form answers with
  office?: number | null; // the pick-up office the create form names; 1 when unset, null for an account set to courier
  offices?: unknown; // what the office list answers with, in place of OFFICES
  createForm?: unknown; // what the create form answers with, in place of one naming `office`
};

const HANG_MS = 10_000;

const EDITABLE = [
  "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
  "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
  "COMMON_STATUS_PROCESSED_AT_THE_INSTOCK",
  "COMMON_STATUS_PREPARED_SHIPPING_FROM_FCOUNTRY",
];

const SERVICES = Object.fromEntries(
  [2, 39, 113, 201, 203, 208, 209].map((id) => [id, { serviceId: id, labelEn: `service ${id}`, servicePriceUsd: 0 }]),
);

export const LIMITS = {
  customPriceLimitNational: 300,
  currentRateNationalBank: 2.7,
  shipmentDeclaredCostForMinInsuranceInUsd: 300,
  parcelDutyPercent: 18,
  shipmentServices: SERVICES,
};

// A row's keys and their types as the live list served them on 11-12-2026 (5 rows, each a
// "department"); every value here is invented.
const office = (addressId: number, addressLabel: string, streetName: string) => ({
  addressId,
  addressLabel,
  cityName: "Tbilisi",
  cityId: null,
  streetName,
  lastName: null,
  firstName: null,
  addressBaseType: "department",
  longitude: 44.8,
  latitude: 41.7,
});

export const OFFICES = [office(1, "Office One", "1 Example St"), office(2, "Office Two", "2 Example Ave")];

const ok = (data: unknown) => Response.json({ data });

// Boxette is PHP: json_encode escapes every non-ASCII character, so a Georgian message is six
// bytes a letter and pushes error_fields far down the body.
const php = (v: unknown, status: number) =>
  new Response(
    JSON.stringify(v).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
    { status, headers: { "Content-Type": "application/json" } },
  );

const EMPTY = "მნიშვნელობა არ უნდა იყოს ცარიელი.";

// What the live API answered on 17-11-2026 to an update of a parcel with 208 that carried no
// invoiceFile.
export const NO_INVOICE = {
  error: {
    code: 30,
    message: "მონაცემები არასწორია. გთხოვთ, შეამოწმოთ ველები.",
    initiator: "App\\Exception\\ValidateInputDataException",
    error_fields: [{ fileExtension: EMPTY }, { fileContentInBase64: EMPTY }],
  },
};

const CUSTOMS = 208;
const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const WRITE_METHODS: Record<string, string> = {
  "shipment/create-shipment": "POST",
  "shipment/update-shipment": "PUT",
  "shipment/delete-shipment": "DELETE",
};
// What the live API answered on 10-12-2026 to an update at the warehouse with the services in another order.
const SERVICES_LOCKED = { error: { code: 30, message: "მიმდინარე სტატუსში სერვისების შეცვლა შეუძლებელია" } };
// An edit form's two values that Boxette keeps its own way, whatever was sent.
const KEPT_ITS_OWN_WAY = { isInsuranceAddPayment: null, serviceDivideInformation: [] };
// A declared parcel's form says it is (read live 27-12-2026), and at the warehouse it then takes no other declaration.

export function startFakeBoxette(state: FakeState) {
  const requests: Request[] = [];

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,

    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname.replace(/^\/api\/v1\//, "");
      const text = await req.text();
      requests.push({ method: req.method, path, body: text ? JSON.parse(text) : null });

      const isJson = (req.headers.get("content-type") ?? "").startsWith("application/json");
      if (path === "common/log-in") {
        const { email, password } = (text ? JSON.parse(text) : {}) as { email?: string; password?: string };
        if (!isJson || !email || !password || email === password) {
          return php({ error: { code: 30, message: "no login in the request" } }, 400);
        }

        return state.loginAnswer ? new Response(state.loginAnswer.body, { status: state.loginAnswer.status }) : ok({ token: state.token });
      }

      if (req.headers.get("authorization") !== `Bearer ${state.token}`) {
        return new Response("unauthorized", { status: 401 });
      }

      if (state.hangs?.includes(path)) {
        await Bun.sleep(HANG_MS);
      }

      const id = url.searchParams.get("shipmentId");
      const parcel = state.parcels.find((p) => String(p.shipmentId) === id);

      const method = WRITE_METHODS[path];
      if (method && (req.method !== method || !isJson)) {
        return new Response("", { status: 405 });
      }

      switch (path) {
        case "common/get-basic-user-data":
          return ok("meAnswer" in state ? state.meAnswer : { roomNumberToShow: state.roomCode, userId: 1 });
        case "common/get-data-for-calculate-shipment-price":
          return ok(LIMITS);
        case "shipment/get-shipment-list":
          return state.failListAfterCreate && requests.some((r) => r.path === "shipment/create-shipment")
            ? new Response("upstream down", { status: 500 })
            : ok("listAnswer" in state ? state.listAnswer : state.parcels);
        case "shipment/get-check-exists-track-code":
          if (!url.searchParams.get("fromCountryId")) {
            return new Response("", { status: 400 });
          }

          return ok(
            "trackAnswer" in state
              ? state.trackAnswer
              : { exists: state.parcels.some((p) => p.trCode === url.searchParams.get("trackCode")) },
          );
        case "shipment/get-data-about-shipment-for-edit-shipment":
          if (state.editAnswer) {
            return new Response(state.editAnswer.body, { status: state.editAnswer.status });
          }

          return parcel && EDITABLE.includes(parcel.commonStatusCode as string)
            ? ok({ ...(parcel.editForm as object), shipmentId: parcel.shipmentId })
            : // Boxette's own answer once a parcel has shipped, read live 17-11-2026: code 30 inside the error.
              Response.json(
                {
                  error: {
                    code: 30,
                    message: "editing this parcel is impossible",
                    initiator: "App\\Exception\\ValidateInputDataException",
                  },
                },
                { status: 400 },
              );
        case "shipment/get-data-about-shipment-for-view":
          return parcel ? ok({ view: true, shipmentId: parcel.shipmentId }) : new Response("", { status: 404 });
        case "shipment/create-shipment":
        case "shipment/update-shipment": {
          const body = JSON.parse(text) as { shipmentId?: number; shipmentServiceIds?: number[]; invoiceFile?: unknown };
          const target = state.parcels.find((p) => path === "shipment/update-shipment" && p.shipmentId === body.shipmentId);
          const held = (target?.editForm as { shipmentServiceIds?: number[] } | undefined)?.shipmentServiceIds;
          if (state.refuseWrites || (body.shipmentServiceIds?.includes(CUSTOMS) && !body.invoiceFile)) {
            return php(NO_INVOICE, 400);
          }

          if (target && target.commonStatusCode !== EXPECTED && JSON.stringify(held) !== JSON.stringify(body.shipmentServiceIds)) {
            return php(SERVICES_LOCKED, 400);
          }

          if (target && state.updateApplies) {
            target.editForm = { ...body, ...KEPT_ITS_OWN_WAY, isDeclared: true };
          }

          if (path === "shipment/create-shipment" && state.createAdds) {
            state.parcels.push(...[state.createAdds].flat());
          }

          if (state.writeAnswer) {
            return new Response(state.writeAnswer.body, { status: state.writeAnswer.status });
          }

          if (state.writeStalls) {
            return new Response(
              new ReadableStream({
                start(c) {
                  c.enqueue(new TextEncoder().encode('{"data":'));
                },
              }),
              { status: 200 },
            );
          }

          return ok(path === "shipment/create-shipment" && "createAnswer" in state ? state.createAnswer : { shipmentId: 999 });
        }
        case "shipment/delete-shipment": {
          if (state.deleteRefused) {
            return php({ error: { code: 30, message: "deleting this parcel is impossible" } }, 400);
          }

          const gone = (JSON.parse(text) as { shipmentId: number }).shipmentId;
          if (!state.deleteStays) {
            state.parcels = state.parcels.filter((p) => p.shipmentId !== gone);
          }
          return state.writeAnswer ? new Response(state.writeAnswer.body, { status: state.writeAnswer.status }) : ok(null);
        }
        // The form's other keys as the live one carried them on 11-12-2026, each null or empty there.
        case "shipment/get-data-about-shipment-for-create-shipment":
          return ok(
            "createForm" in state
              ? state.createForm
              : {
                  trackCode: null,
                  onlineShop: null,
                  departIdPreDelivery: "office" in state ? state.office : 1,
                  addressIdPreDelivery: null,
                },
          );
        case "shipment/get-available-delivery-addresses-for-shipment":
          return ok("offices" in state ? state.offices : OFFICES);
        case "dictionary/get-shipments-types":
          return ok([
            { shipmentTypeId: 3, shipmentTypeName: "სხვა" },
            { shipmentTypeId: 21, shipmentTypeName: "სათამაშოები" },
          ]);
        default:
          return new Response(`no ${path}`, { status: 404 });
      }
    },
  });

  return { url: `http://127.0.0.1:${server.port}/api/v1/`, requests, stop: () => server.stop(true) };
}

// Everything but reads and the login: what a preview and every refusal must never send.
export const writes = (requests: Request[]): Request[] => requests.filter((r) => r.method !== "GET" && r.path !== "common/log-in");
