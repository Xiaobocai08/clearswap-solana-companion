// Run in an open playwright-cli session on the local app. Use OFFLINE=1 for reproducible captures.
async (initialPage) => {
  const origin=await initialPage.evaluate(()=>location.origin);
  let page;
  const errors=[],httpErrors=[],external=[],failed=[],captures=[];
  function observe(page) {
    page.on('pageerror',err=>errors.push(err.message));
    page.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text());});
    page.on('response',r=>{if(r.status()>=400) httpErrors.push(r.status()+' '+r.url());});
    page.on('request',r=>{if(/^https?:/.test(r.url()) && !r.url().startsWith(origin+'/')) external.push(r.url());});
    page.on('requestfailed',r=>failed.push(r.url()+' '+r.failure()?.errorText));
  }
  const requireState=(condition,message)=>{if(!condition) throw Error(message);};
  const shot=async(name)=>{
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:'output/playwright/'+name+'.png',animations:'disabled'});
    captures.push(name);
  };
  const idle=async()=>page.waitForFunction(()=>!document.querySelector('#check-button').disabled && !document.querySelector('#create-button').disabled);
  let payUrl;
  for(const [device,width,height] of [['mobile',390,844],['desktop',1440,960]]) {
    const context=await initialPage.context().browser().newContext({viewport:{width,height},deviceScaleFactor:1,
      isMobile:device==='mobile',hasTouch:device==='mobile',reducedMotion:'reduce'});
    page=await context.newPage();observe(page);
    await page.goto(origin+'/');
    requireState(await page.evaluate(()=>navigator.maxTouchPoints>0)===(device==='mobile'),'Touch emulation mismatch.');
    await page.getByText('Safe to swap',{exact:true}).waitFor();
    await idle();
    requireState(await page.locator('.check').count()===5,'Missing safety breakdown.');
    await page.evaluate(()=>document.fonts.ready);
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    requireState(await fits(),'Safety screen overflow.');
    await shot(device+'-safety');
    await page.getByText('Can anyone mint or freeze it?',{exact:true}).click();
    await page.getByText('The mint and freeze permissions are both revoked on Solana.').waitFor();
    await page.getByRole('button',{name:'USDC',exact:true}).click();
    await page.getByText('Use caution',{exact:true}).waitFor();await idle();
    await page.getByRole('button',{name:/^New pool /}).last().click();
    await page.getByText('High risk — think twice',{exact:true}).waitFor();await idle();
    if(device==='desktop') await shot('desktop-high-risk');
    await page.getByRole('button',{name:'$1,000',exact:true}).click();
    await page.getByText(/\$1,000 swap/i).waitFor();await idle();
    await page.getByRole('button',{name:'Pay Any Token'}).click();
    await page.getByLabel('Item name').fill('Specialty pour-over coffee');
    // Public recipient from the Solana Pay specification's example, entered only for this local audit.
    await page.getByLabel('Recipient wallet').fill('mvines9iiHiQTysrwkJjGf2gb9Ex9jXJX8ns3qwf2kN');
    await page.getByLabel('Local price').fill('6.50');
    await page.getByLabel('Fiat currency').selectOption('EUR');await idle();
    const usdc=await page.locator('#pay-token option').filter({hasText:'USDC ·'}).getAttribute('value');
    await page.getByLabel('Pay with',{exact:true}).selectOption(usdc);await idle();
    await page.locator('#qr').waitFor();
    await page.locator('#qr').evaluate(img=>img.decode());
    requireState(await fits(),'Checkout screen overflow.');
    payUrl=await page.locator('#open-wallet').getAttribute('href');
    requireState(payUrl.includes('spl-token='+usdc),'Wrong recipient token.');
    if(device==='mobile') {
      await shot('mobile-checkout');
      await page.locator('#receipt-content').scrollIntoViewIfNeeded();
      await page.screenshot({path:'output/playwright/mobile-payment.png',animations:'disabled'});
      captures.push('mobile-payment');
    } else {
      await shot('desktop-checkout');
      await page.locator('#qr').screenshot({path:'output/playwright/payment-qr.png'});
    }
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
    await page.getByRole('button',{name:'Copy pay link'}).click();
    await page.getByText('Solana Pay link copied.',{exact:true}).waitFor();
    requireState(await page.evaluate(()=>navigator.clipboard.readText())===payUrl,'Pay link clipboard mismatch.');
    await page.getByRole('button',{name:'Copy Blink URL'}).click();
    await page.locator('#copy-status').filter({hasText:/Blink URL copied|Local checkout URL copied/}).waitFor();
    const blink=await page.evaluate(()=>navigator.clipboard.readText());
    requireState(blink.includes('/pay/') || blink.includes('dial.to/'),'Missing Blink link.');
    if(blink.startsWith(origin+'/pay/')) {
      await page.goto(blink);await page.locator('#qr').waitFor();await idle();
      requireState(await page.locator('#open-wallet').getAttribute('href')===payUrl,'Shared checkout changed the invoice.');
    }
    const launched=await page.locator('#pay-token option').filter({hasText:'(new pool)'}).last().getAttribute('value');
    await page.getByLabel('Pay with',{exact:true}).selectOption(launched);await idle();
    await page.getByText('Payment blocked · high risk').waitFor();
    requireState(await page.locator('#pay-tools').isHidden(),'Blocked payment still has a QR or payment links.');
    await page.getByRole('button',{name:'Safety Check',exact:true}).click();
    await page.getByRole('button',{name:'Refresh live data'}).click();await idle();
    await context.close();
  }
  const result={viewports:['390×844','1440×960'],captures,payUrl,consoleErrors:errors,httpErrors,externalRequests:external,failedRequests:failed};
  requireState(errors.length+httpErrors.length+external.length+failed.length===0,JSON.stringify(result));
  return result;
}
