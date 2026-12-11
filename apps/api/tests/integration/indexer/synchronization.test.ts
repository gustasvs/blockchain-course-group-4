import { randomBytes } from "node:crypto";
import { Contract, JsonRpcProvider, parseEther, Transaction, Wallet } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiPath,
  buildDomain,
  disputeDepositOf,
  EXCLUSIVE_TEMPLATE,
  ORDER_TERMS_TYPES,
} from "@group4/shared";
import type {
  ConfigDto,
  DeliveryDto,
  DisputeDto,
  OrderDto,
  OrderTermsJson,
  PurchaseDto,
} from "@group4/shared";
import { MARKETPLACE_ABI } from "@group4/shared/abi/marketplace-abi";
import { expectBalanceMatchesChain, sha256Hex } from "../../helpers/assertions.ts";
import { TestUser } from "../../helpers/client.ts";
import { startTestApp, withTestDb } from "../../helpers/environment.ts";
import type { TestApp } from "../../helpers/environment.ts";
import {
  acceptedOrder,
  deliveredOrder,
  fundedOrder,
  HOUR,
  INDEPENDENT_ARBITRATOR,
  listOrders,
} from "../../helpers/flows.ts";
import { freshPair } from "../../helpers/members.ts";

const randomHash = () => `0x${randomBytes(32).toString("hex")}`;

async function eventCount(app: TestApp): Promise<number> {
  const result = await app.ctx.db.query(
    "SELECT count(*)::int AS n FROM chain_events WHERE deployment_id = $1",
    [app.ctx.manifest.deploymentId],
  );
  return Number(result.rows[0]?.["n"]);
}

describe("indexing what happens outside the application", () => {
  let app: TestApp;
  let arbitrator: TestUser;

  beforeAll(async () => {
    app = await startTestApp();
    arbitrator = TestUser.demo(app, "arbitrator");
    await arbitrator.login();
  });
  afterAll(async () => {
    await app.stop();
  });

  /** Terms the two parties signed by hand, never shown to the API. */
  async function fundManually(
    buyer: TestUser,
    seller: TestUser,
    priceWei: bigint,
  ): Promise<{ orderKey: string; terms: OrderTermsJson }> {
    const { manifest } = app.ctx;
    const now = await app.chainTime();
    const terms: OrderTermsJson = {
      deploymentId: manifest.deploymentId,
      requestId: randomHash(),
      buyer: buyer.address,
      seller: seller.address,
      briefHash: randomHash(),
      partyDetailsHash: randomHash(),
      licenceMode: 0,
      licenceTemplateHash: EXCLUSIVE_TEMPLATE.hash,
      priceWei: priceWei.toString(),
      deliveryDuration: String(24 * HOUR),
      reviewDuration: String(24 * HOUR),
      arbitrationDuration: String(24 * HOUR),
      offerCreatedAt: String(now - 10),
      fundingExpiry: String(now + HOUR),
      arbitrator: INDEPENDENT_ARBITRATOR,
      treasury: manifest.treasury,
      feeBps: manifest.feeBps,
      disputeDepositBps: manifest.disputeDepositBps,
    };
    const domain = buildDomain(manifest.chainId, manifest.contractAddress);
    const buyerSignature = await buyer.wallet.signTypedData(domain, ORDER_TERMS_TYPES, terms);
    const sellerSignature = await seller.wallet.signTypedData(domain, ORDER_TERMS_TYPES, terms);
    await buyer.send(
      buyer.contract.payIntoEscrowAndStartOrder(terms, buyerSignature, sellerSignature, { value: priceWei }),
    );
    const orderKey = await buyer.contract.buildOrderKeyFromParticipants(
      terms.buyer,
      terms.seller,
      terms.requestId,
    );
    return { orderKey, terms };
  }

  it("projects an order funded with hand-signed terms as a minimal row, then its delivery, dispute, and resolution", async () => {
    const { buyer, seller } = await freshPair(app);
    const price = parseEther("0.1");
    const { orderKey } = await fundManually(buyer, seller, price);

    const found = (await listOrders(buyer, "BUYER")).find((o) => o.orderKey === orderKey);
    expect(found).toBeDefined();
    const order = await buyer.get<OrderDto>("order", { id: found?.id ?? "" });
    expect(order.metadataAvailable).toBe(false);
    expect(order.brief).toBeNull();
    expect(order.chain?.state).toBe("FUNDED");
    expect(order.chain?.priceWei).toBe(price.toString());
    expect(order.chain?.arbitrator).toBe(INDEPENDENT_ARBITRATOR);
    expect((await listOrders(seller, "SELLER")).map((o) => o.id)).toContain(order.id);
    expect((await listOrders(arbitrator, "ARBITRATOR")).map((o) => o.id)).not.toContain(order.id);

    // A delivery whose file the API never received: the hashes are recorded, no file is served.
    const contentHash = randomHash();
    await seller.send(seller.contract.submitDelivery(orderKey, contentHash, randomHash()));
    const submitted = await buyer.get<OrderDto>("order", { id: order.id });
    expect(submitted.chain?.state).toBe("SUBMITTED");
    expect(submitted.chain?.contentHash).toBe(contentHash);
    const delivery = await buyer.get<DeliveryDto>("orderDelivery", { id: order.id });
    expect(delivery.confirmed).toBeNull();

    // A dispute with a reason the API never saw: the case exists, the reason is unknown.
    await buyer.send(
      buyer.contract.openComplaint(orderKey, randomHash(), { value: disputeDepositOf(price) }),
    );
    const disputes = await arbitrator.get<{ items: DisputeDto[] }>(
      "disputes",
      {},
      { status: "active", limit: 100 },
    );
    const dispute = disputes.items.find((d) => d.orderKey === orderKey);
    expect(dispute?.status).toBe("ACTIVE");
    expect(dispute?.reason).toBeNull();
    expect(dispute?.reasonCanonical).toBeNull();

    // The named arbitrator can still decide it through the application.
    const prepared = await arbitrator.post<{ resolutionHash: string }>(
      "disputeResolution",
      { id: dispute?.id ?? "" },
      {
        buyerRefundWei: (price / 2n).toString(),
        grantLicence: false,
        reason: "Decided without the original documents.",
      },
    );
    await arbitrator.send(
      arbitrator.contract.arbitratorDecides(orderKey, price / 2n, false, prepared.resolutionHash),
    );
    const settled = await buyer.get<OrderDto>("order", { id: order.id });
    expect(settled.chain?.outcome).toBe("ARBITRATED");
    expect((await expectBalanceMatchesChain(buyer)).creditWei).toBe((price / 2n).toString());
  });

  it("drops the prepared reason when the dispute opened on-chain carries a different hash", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await deliveredOrder(app, buyer, seller);
    const draft = await buyer.post<{ disputeId: string; reasonHash: string }>(
      "orderDisputes",
      { id: order.id },
      { reason: "The prepared reason" },
    );
    const otherHash = randomHash();
    await buyer.send(
      buyer.contract.openComplaint(order.orderKey, otherHash, {
        value: disputeDepositOf(BigInt(order.chain?.priceWei ?? "0")),
      }),
    );
    const dispute = await buyer.get<DisputeDto>("dispute", { id: draft.disputeId });
    expect(dispute.status).toBe("ACTIVE");
    expect(dispute.reasonHash).toBe(otherHash);
    expect(dispute.reason).toBeNull();
  });

  it("records nothing for a transaction that reverted on-chain", async () => {
    const { buyer, seller } = await freshPair(app);
    const order = await fundedOrder(app, buyer, seller);
    const before = await app.ctx.db.query("SELECT version, chain_state FROM orders WHERE id = $1", [
      order.id,
    ]);
    const events = await eventCount(app);
    // Accepting a delivery that was never submitted reverts. With an explicit gas limit there is
    // no estimation, so the node mines the call with status 0 (and reports the revert to the sender).
    const call = await buyer.contract.acceptDelivery.populateTransaction(order.orderKey);
    const signed = await buyer.wallet.signTransaction(
      await buyer.wallet.populateTransaction({ ...call, gasLimit: 300_000n }),
    );
    const hash = Transaction.from(signed).hash ?? "";
    await app.ctx.chain.provider.send("eth_sendRawTransaction", [signed]).catch(() => null);
    const receipt = await app.ctx.chain.provider.waitForTransaction(hash, 1, 10_000);
    expect(receipt?.status).toBe(0);
    await app.sync();
    expect(await eventCount(app)).toBe(events);
    const after = await app.ctx.db.query("SELECT version, chain_state FROM orders WHERE id = $1", [
      order.id,
    ]);
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect((await buyer.get<OrderDto>("order", { id: order.id })).chain?.state).toBe("FUNDED");
  });

  it("reports an indexed block that covers the caller's confirmed transaction and never passes the head", async () => {
    const { buyer, seller } = await freshPair(app);
    const { order } = await deliveredOrder(app, buyer, seller);
    const receipt = await buyer.send(buyer.contract.acceptDelivery(order.orderKey));
    const view = await buyer.get<OrderDto>("order", { id: order.id });
    const head = await app.ctx.chain.provider.getBlockNumber();
    expect(view.indexedBlock).toBeGreaterThanOrEqual(receipt.blockNumber);
    expect(view.indexedBlock).toBeLessThanOrEqual(head);
    expect(view.chain?.state).toBe("SETTLED");
    const config = await buyer.get<ConfigDto>("config");
    expect(config.sync.halted).toBe(false);
    expect(config.sync.indexedBlock).toBeGreaterThanOrEqual(receipt.blockNumber);
    expect(config.sync.lagBlocks ?? 99).toBeLessThanOrEqual(5);
    const purchases = await buyer.get<{ items: PurchaseDto[]; indexedBlock: number }>(
      "myPurchases",
    );
    expect(purchases.indexedBlock).toBeGreaterThanOrEqual(receipt.blockNumber);
  });
});

describe("indexer restarts", () => {
  /** Set the stored cursor back to an earlier block, with that block's real hash and time. */
  async function rewindCursor(provider: JsonRpcProvider, blockNumber: number): Promise<void> {
    const block = await provider.getBlock(blockNumber);
    if (block === null || block.hash === null) throw new Error(`Block ${blockNumber} is missing`);
    const hash = block.hash.toLowerCase();
    await withTestDb((db, deploymentId) =>
      db.query(
        "UPDATE deployments SET cursor_block = $2, cursor_block_hash = $3, cursor_block_time = $4 WHERE deployment_id = $1",
        [deploymentId, block.number, hash, block.timestamp],
      ),
    );
  }

  it("applies every event once when a range is indexed again after a restart", async () => {
    const first = await startTestApp();
    let second: TestApp | null = null;
    try {
      const startBlock = await first.ctx.chain.provider.getBlockNumber();
      const { buyer, seller } = await freshPair(first);
      const { order, upload } = await acceptedOrder(first, buyer, seller, {
        priceWei: parseEther("0.7"),
      });
      await first.sync();
      const events = await eventCount(first);
      const credits = await first.ctx.db.query(
        "SELECT wallet, credited_wei, withdrawn_wei FROM credits WHERE deployment_id = $1 ORDER BY wallet",
        [first.ctx.manifest.deploymentId],
      );
      const orderRow = await first.ctx.db.query(
        "SELECT version, chain_state, outcome FROM orders WHERE id = $1",
        [order.id],
      );
      // Read the block before the provider is closed, then rewind while nothing indexes.
      const provider = new JsonRpcProvider(first.config.rpcUrl, undefined, { staticNetwork: true });
      await first.stop();
      try {
        await rewindCursor(provider, startBlock);
      } finally {
        provider.destroy();
      }
      // A new process reads the rewound cursor and indexes the whole range again.
      second = await startTestApp();
      await second.sync();
      expect(second.ctx.sync.indexedBlock).toBeGreaterThan(startBlock);
      expect(await eventCount(second)).toBe(events);
      const creditsAfter = await second.ctx.db.query(
        "SELECT wallet, credited_wei, withdrawn_wei FROM credits WHERE deployment_id = $1 ORDER BY wallet",
        [second.ctx.manifest.deploymentId],
      );
      expect(creditsAfter.rows).toEqual(credits.rows);
      expect(
        (
          await second.ctx.db.query(
            "SELECT version, chain_state, outcome FROM orders WHERE id = $1",
            [order.id],
          )
        ).rows,
      ).toEqual(orderRow.rows);

      const buyerAgain = buyer.withApp(second);
      const purchases = await buyerAgain.get<{ items: PurchaseDto[] }>("myPurchases");
      expect(purchases.items).toHaveLength(1);
      await expectBalanceMatchesChain(seller.withApp(second));
      const got = await buyerAgain.request<Buffer>(
        "GET",
        apiPath("fileDownload", { id: upload.finalFile.id }),
      );
      expect(sha256Hex(got.body)).toBe(upload.contentHash);
    } finally {
      if (second !== null) await second.stop();
    }
  });

  it("catches up on transactions mined while no indexer was running", async () => {
    const first = await startTestApp();
    const { buyer, seller } = await freshPair(first);
    const { order, upload } = await deliveredOrder(first, buyer, seller);
    await first.stop();

    // The buyer accepts from a plain wallet while the application is down.
    const provider = new JsonRpcProvider(first.config.rpcUrl, undefined, { staticNetwork: true });
    try {
      const wallet = new Wallet(buyer.wallet.privateKey, provider);
      const contract = new Contract(first.ctx.manifest.contractAddress, MARKETPLACE_ABI, wallet);
      const accept = contract.getFunction("acceptDelivery");
      const receipt = await (await accept(order.orderKey)).wait();
      expect(receipt?.status).toBe(1);
    } finally {
      provider.destroy();
    }

    const second = await startTestApp();
    try {
      await second.sync();
      const buyerAgain = buyer.withApp(second);
      const settled = await buyerAgain.get<OrderDto>("order", { id: order.id });
      expect(settled.chain?.state).toBe("SETTLED");
      expect(settled.chain?.outcome).toBe("ACCEPTED");
      const got = await buyerAgain.request<Buffer>(
        "GET",
        apiPath("fileDownload", { id: upload.finalFile.id }),
      );
      expect(got.status).toBe(200);
      await expectBalanceMatchesChain(seller.withApp(second));
    } finally {
      await second.stop();
    }
  });
});
