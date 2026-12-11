/**
 * fundOrder signature and replay rules: each signature role, the EIP-712 domain, terms changed
 * after signing, the deployment id, and an offer signed before a chain reset.
 */
import { expect } from "chai";
import { NON_EXCLUSIVE_TEMPLATE, buildDomain, type TypedDataDomainJson } from "@group4/shared";
import { ethers, networkHelpers } from "../helpers/connection.ts";
import { MODE, randomHash } from "../helpers/constants.ts";
import {
  defaultConfig,
  deployMarketplace,
  domainOf,
  loadMarketplace,
  type Fixture,
} from "../helpers/fixture.ts";
import {
  buildOrderTerms,
  sendFund,
  signByParties,
  signTerms,
  type OrderTerms,
  type SignedTerms,
} from "../helpers/order-terms.ts";

describe("fundOrder signatures and replay", function () {
  let fx: Fixture;

  beforeEach(async function () {
    fx = await loadMarketplace();
  });

  async function signedWith(domain: TypedDataDomainJson, terms: OrderTerms): Promise<SignedTerms> {
    return {
      terms,
      buyerSignature: await signTerms(fx.buyer, terms, domain),
      sellerSignature: await signTerms(fx.seller, terms, domain),
    };
  }

  describe("signature roles", function () {
    it("accepts both correct signatures", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      await expect(sendFund(fx, signed)).not.to.revert(ethers);
    });

    it("rejects a buyer signature made by another key", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx), fx.stranger, fx.seller);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidBuyerSignature",
      );
    });

    it("rejects a seller signature made by another key", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx), fx.buyer, fx.stranger);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidSellerSignature",
      );
    });

    it("rejects the buyer signing in the seller's place", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx), fx.buyer, fx.buyer);
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidSellerSignature",
      );
    });

    it("rejects swapped signatures", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      const swapped = {
        terms: signed.terms,
        buyerSignature: signed.sellerSignature,
        sellerSignature: signed.buyerSignature,
      };
      await expect(sendFund(fx, swapped)).to.be.revertedWithCustomError(
        fx.marketplace,
        "InvalidBuyerSignature",
      );
    });

    it("rejects malformed and empty signatures", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      await expect(sendFund(fx, { ...signed, buyerSignature: "0x" })).to.be.revertedWithCustomError(
        fx.marketplace,
        "ECDSAInvalidSignatureLength",
      );
      await expect(
        sendFund(fx, { ...signed, sellerSignature: signed.sellerSignature.slice(0, 100) }),
      ).to.be.revertedWithCustomError(fx.marketplace, "ECDSAInvalidSignatureLength");
    });
  });

  describe("domain", function () {
    const wrongDomains: Record<string, (domain: TypedDataDomainJson) => TypedDataDomainJson> = {
      "another chain id": (d) => ({ ...d, chainId: d.chainId + 1 }),
      "another verifying contract": (d) => ({
        ...d,
        verifyingContract: ethers.Wallet.createRandom().address,
      }),
      "another name": (d) => ({ ...d, name: "OtherMarketplace" }),
      "another version": (d) => ({ ...d, version: "2" }),
    };
    for (const [name, change] of Object.entries(wrongDomains)) {
      it(`rejects signatures over ${name}`, async function () {
        const signed = await signedWith(change(fx.domain), await buildOrderTerms(fx));
        await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
          fx.marketplace,
          "InvalidBuyerSignature",
        );
      });
    }
  });

  describe("terms changed after signing", function () {
    const changes: Record<string, (terms: OrderTerms) => Partial<OrderTerms>> = {
      "licence mode and its template": () => ({
        licenceMode: MODE.RESALE_PERMITTED,
        licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash,
      }),
      price: (t) => ({ priceWei: t.priceWei - 1n }),
      "request id": () => ({ requestId: randomHash() }),
      "brief hash": () => ({ briefHash: randomHash() }),
      "party-details hash": () => ({ partyDetailsHash: randomHash() }),
      "delivery duration": (t) => ({ deliveryDuration: t.deliveryDuration + 1n }),
      "review duration": (t) => ({ reviewDuration: t.reviewDuration + 1n }),
      "arbitration duration": (t) => ({ arbitrationDuration: t.arbitrationDuration + 1n }),
      "funding expiry": (t) => ({ fundingExpiry: t.fundingExpiry + 1n }),
      "offer creation time": (t) => ({ offerCreatedAt: t.offerCreatedAt - 1n }),
      arbitrator: () => ({ arbitrator: fx.admin.address }),
    };
    for (const [name, change] of Object.entries(changes)) {
      it(`rejects a changed ${name}`, async function () {
        const signed = await signByParties(fx, await buildOrderTerms(fx));
        const altered = { ...signed, terms: { ...signed.terms, ...change(signed.terms) } };
        await expect(sendFund(fx, altered)).to.be.revertedWithCustomError(
          fx.marketplace,
          "InvalidBuyerSignature",
        );
      });
    }

    it("rejects a changed template hash alone before checking signatures", async function () {
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      const altered = {
        ...signed,
        terms: { ...signed.terms, licenceTemplateHash: NON_EXCLUSIVE_TEMPLATE.hash },
      };
      await expect(sendFund(fx, altered)).to.be.revertedWithCustomError(
        fx.marketplace,
        "LicenceTemplateMismatch",
      );
    });
  });

  describe("deployment id and reset", function () {
    it("rejects terms carrying another deployment id with DeploymentMismatch", async function () {
      const signed = await signByParties(
        fx,
        await buildOrderTerms(fx, { deploymentId: randomHash() }),
      );
      await expect(sendFund(fx, signed)).to.be.revertedWithCustomError(
        fx.marketplace,
        "DeploymentMismatch",
      );
    });

    it("an offer for the first deployment cannot be funded on a second one", async function () {
      const second = await deployMarketplace(defaultConfig(randomHash(), fx.admin.address), [
        fx.admin.address,
        fx.arbitrator2.address,
      ]);
      const signed = await signByParties(fx, await buildOrderTerms(fx));
      const onSecond = { ...fx, marketplace: second };
      await expect(sendFund(onSecond, signed)).to.be.revertedWithCustomError(
        second,
        "DeploymentMismatch",
      );

      // Old deployment id, signatures made against the new contract's own domain.
      const resigned = await signedWith(await domainOf(second), signed.terms);
      await expect(sendFund(onSecond, resigned)).to.be.revertedWithCustomError(
        second,
        "DeploymentMismatch",
      );

      // New deployment id but signatures for the first contract's domain.
      const newTerms = { ...signed.terms, deploymentId: await second.deploymentId() };
      const oldDomain = await signedWith(fx.domain, newTerms);
      await expect(sendFund(onSecond, oldDomain)).to.be.revertedWithCustomError(
        second,
        "InvalidBuyerSignature",
      );

      // The same parties can fund a fresh offer on the new deployment.
      const fresh = await signedWith(await domainOf(second), newTerms);
      await expect(sendFund(onSecond, fresh)).not.to.revert(ethers);
    });

    it("after a reset the same contract address and wallets repeat, the old offer still fails", async function () {
      const snapshot = await networkHelpers.takeSnapshot();
      const before = await deployMarketplace(defaultConfig(randomHash(), fx.admin.address), [
        fx.arbitrator2.address,
      ]);
      const beforeFx = { ...fx, marketplace: before, deploymentId: await before.deploymentId() };
      beforeFx.domain = await domainOf(before);
      const oldOffer = await signByParties(beforeFx, await buildOrderTerms(beforeFx));
      await snapshot.restore();

      const after = await deployMarketplace(defaultConfig(randomHash(), fx.admin.address), [
        fx.arbitrator2.address,
      ]);
      const afterFx = { ...fx, marketplace: after };
      expect(await after.getAddress()).to.equal(await before.getAddress());
      expect(await domainOf(after)).to.deep.equal(beforeFx.domain);
      expect(await after.deploymentId()).not.to.equal(beforeFx.deploymentId);

      // Identical domain, so the signatures still recover; only the deployment id stops it.
      await expect(sendFund(afterFx, oldOffer)).to.be.revertedWithCustomError(
        after,
        "DeploymentMismatch",
      );
    });
  });

  it("builds the domain from the chain id and the contract address", async function () {
    const { chainId } = await ethers.provider.getNetwork();
    expect(fx.domain).to.deep.equal(buildDomain(Number(chainId), fx.address));
  });
});
