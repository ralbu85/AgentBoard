const {test}=require('node:test')
const assert=require('node:assert/strict')
const {webUrl}=require('../url.cjs')

test('the app opens only plain web addresses, never files, scripts, credentials or other protocols',()=>{
  for(const url of ['file:///etc/passwd','javascript:alert(1)','data:text/html,test','mailto:x@example.com','https://user:password@example.com','https://example.com/\n'])assert.throws(()=>webUrl(url))
  assert.equal(webUrl('http://localhost:3000'),'http://localhost:3000/')
  assert.equal(webUrl('https://example.com'),'https://example.com/')
})
